import { z } from 'zod'
import {
  calculateTotalAmount,
  OPEN_ENROLLMENT_STATUSES,
  validateDiscount,
} from '@/domain/enrollment'
import { reserveClassSeats } from '@/gateways/class-seat-lock'
import { enrollmentGateway } from '@/gateways/enrollment-gateway'
import { paymentGateway } from '@/gateways/payment-gateway'
import type { Prisma } from '@/generated/prisma/client'
import { db } from '@/lib/db'
import { roundHalfUp, toNumber, toNumberOrNull } from '@/lib/decimal'
import { resolveOwedPlanAmount } from '@/use-cases/enrollments/pricing'

export const reinstateStudentSchema = z.object({
  schoolId: z.string().min(1),
  studentId: z.uuid(),
})

/**
 * Brings an archived student back among the active ones. Its closed enrollments stay
 * `COMPLETED` with their end month and remaining debt: a return in a later period is
 * re-enrolled through the usual enrollment dialog. A return within the period the student left
 * reopens the departed enrollment instead, through `undoStudentDeparture`.
 */
export async function reinstateStudent(input: z.input<typeof reinstateStudentSchema>) {
  const parsed = reinstateStudentSchema.safeParse(input)
  if (!parsed.success) return 'validationError' as const
  const { schoolId, studentId } = parsed.data

  // An update is not filtered by the soft-delete extension: matching `isActive: false` here
  // both finds the archived row and refuses a student of another school or already active.
  const reinstated = await db.student.updateMany({
    where: { schoolId, id: studentId, isActive: false },
    data: { isActive: true, leftAt: null },
  })
  return reinstated.count === 0 ? ('notFound' as const) : ('OK' as const)
}

type Client = Prisma.TransactionClient | typeof db

const departureEnrollmentSelect = {
  id: true,
  status: true,
  endMonth: true,
  totalAmount: true,
  discount: true,
  startMonth: true,
  firstInstallmentAmount: true,
  writeOffAmount: true,
  plan: {
    select: { id: true, name: true, amount: true, paymentSchedule: true, isActive: true },
  },
  payments: { where: { isActive: true }, select: { amount: true } },
  classAssignments: {
    orderBy: { startAt: 'desc' },
    take: 1,
    select: {
      id: true,
      endAt: true,
      classPeriod: {
        select: {
          id: true,
          name: true,
          isActive: true,
          capacity: true,
          period: { select: { id: true, name: true, startAt: true, endAt: true } },
        },
      },
    },
  },
} satisfies Prisma.EnrollmentSelect

/**
 * Enrollments of a student that matter to its return, most recent first: those a departure
 * closed (`COMPLETED` with an end month) and those still open, each with its last class.
 *
 * Read from the enrollment, the soft-delete extension lets an archived student through: it
 * only filters the root of a read.
 */
export function findDepartureEnrollments(client: Client, schoolId: string, studentId: string) {
  return client.enrollment.findMany({
    where: {
      schoolId,
      studentId,
      OR: [
        { status: 'COMPLETED', endMonth: { not: null } },
        { status: { in: [...OPEN_ENROLLMENT_STATUSES] } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    select: departureEnrollmentSelect,
  })
}

export type DepartureEnrollment = Awaited<ReturnType<typeof findDepartureEnrollments>>[number]

export function paidOnDepartureEnrollment(enrollment: Pick<DepartureEnrollment, 'payments'>) {
  return roundHalfUp(
    enrollment.payments.reduce((sum, payment) => sum + toNumber(payment.amount), 0)
  )
}

/**
 * Total an enrollment closed by a departure owes again once the departure is undone. The
 * archive cut `totalAmount` to the installments due through the last month without keeping the
 * former total: it is rebuilt as any enrollment total, the plan amount owed from the start month
 * minus the discount. A plan repriced since the enrollment therefore restores its current price.
 */
export async function restoredDepartureTotal(
  schoolId: string,
  enrollment: Pick<
    DepartureEnrollment,
    'id' | 'plan' | 'discount' | 'startMonth' | 'firstInstallmentAmount'
  >
) {
  const owed = await resolveOwedPlanAmount(schoolId, enrollment.id, enrollment.plan, {
    startMonth: enrollment.startMonth,
    firstInstallmentAmount: toNumberOrNull(enrollment.firstInstallmentAmount),
  })
  if (owed === 'notFound') return 'departureNotFound' as const
  if (typeof owed === 'string') return owed
  const discount = toNumber(enrollment.discount)
  if (validateDiscount(owed, discount) !== 'OK') return 'discountExceedsPlan' as const
  return roundHalfUp(calculateTotalAmount(owed, discount))
}

/**
 * Undoes a departure inside `tx`: the student is active again and each enrollment of
 * `enrollmentIds`, closed by `archiveStudent`, is reopened — `ACTIVE`, no end month, its total
 * restored (`restoredDepartureTotal`), its write-off cancelled and its last class assignment
 * reopened, so the student is back in its class from the day it first joined it.
 *
 * Without enrollment, this is `reinstateStudent`. Stopped meals and childcare are not resumed.
 *
 * A refusal is returned after the student row was written: the caller rolls `tx` back on any
 * string result. The total is written under the debtor family's lock, as a payment is; the
 * class seat is taken under the class lock, and a period that gained an open enrollment since
 * the departure is refused rather than doubled.
 */
export async function undoStudentDeparture(
  tx: Prisma.TransactionClient,
  input: { schoolId: string; studentId: string; enrollmentIds: readonly string[] }
) {
  const { schoolId, studentId } = input

  // First write: the reads below go through the soft-delete extension, which hides an archived
  // student. It also refuses a student of another school or already active.
  const reinstated = await tx.student.updateMany({
    where: { schoolId, id: studentId, isActive: false },
    data: { isActive: true, leftAt: null },
  })
  if (reinstated.count === 0) return 'notFound' as const

  const enrollments: {
    id: string
    classPeriodId: string
    previousTotalAmount: number
    totalAmount: number
    paid: number
  }[] = []

  for (const enrollmentId of [...new Set(input.enrollmentIds)].sort()) {
    const debtor = await enrollmentGateway.findDebtorFamily(tx, schoolId, enrollmentId)
    if (debtor?.familyId) await paymentGateway.lockFamilyForPayment(tx, schoolId, debtor.familyId)

    const enrollment = await tx.enrollment.findFirst({
      where: {
        schoolId,
        id: enrollmentId,
        studentId,
        status: 'COMPLETED',
        endMonth: { not: null },
      },
      select: departureEnrollmentSelect,
    })
    const assignment = enrollment?.classAssignments[0]
    if (!enrollment || !assignment) return 'departureNotFound' as const
    const { classPeriod } = assignment

    await enrollmentGateway.lockStudentInPeriod(tx, schoolId, studentId, classPeriod.period.id)
    const open = await enrollmentGateway.findActiveInPeriod(
      tx,
      schoolId,
      studentId,
      classPeriod.period.id
    )
    if (open) return 'duplicateEnrollment' as const

    if (assignment.endAt !== null) {
      const seat = await reserveClassSeats(tx, schoolId, classPeriod.id)
      if (seat !== 'OK') return seat === 'classFull' ? seat : ('classNotFound' as const)
    }

    const totalAmount = await restoredDepartureTotal(schoolId, enrollment)
    if (typeof totalAmount === 'string') return totalAmount
    const paid = paidOnDepartureEnrollment(enrollment)
    if (paid > totalAmount) return 'totalBelowPaid' as const

    await tx.enrollment.update({
      where: { id_schoolId: { id: enrollment.id, schoolId } },
      data: {
        status: 'ACTIVE',
        endMonth: null,
        totalAmount,
        writeOffAmount: null,
        writeOffReason: null,
      },
    })
    await tx.classAssignment.updateMany({
      where: { schoolId, id: assignment.id, enrollmentId: enrollment.id },
      data: { endAt: null },
    })

    enrollments.push({
      id: enrollment.id,
      classPeriodId: classPeriod.id,
      previousTotalAmount: toNumber(enrollment.totalAmount),
      totalAmount,
      paid,
    })
  }

  return { enrollments }
}
