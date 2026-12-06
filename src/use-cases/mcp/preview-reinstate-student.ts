import type { z } from 'zod'
import { checkCapacity } from '@/domain/class-period'
import type { McpFinding } from '@/domain/mcp-draft'
import { startMonthFromDate } from '@/domain/payment-schedule'
import { schoolToday } from '@/domain/school-date'
import { reopenableDepartures } from '@/domain/student-departure'
import { classPeriodGateway } from '@/gateways/class-period-gateway'
import { mcpReadGateway } from '@/gateways/mcp-read-gateway'
import { db } from '@/lib/db'
import { roundHalfUp, toNumber, toNumberOrNull } from '@/lib/decimal'
import { getSchoolRegionalSettings } from '@/lib/school-regional-settings'
import {
  findDepartureEnrollments,
  paidOnDepartureEnrollment,
  restoredDepartureTotal,
} from '@/use-cases/students/reinstate-student'
import { blockedPreview, saveDraftPreview } from './draft-response'
import type { DraftScope } from './draft-scope'
import { previewReinstateStudentSchema } from './schemas'

export const REINSTATE_STUDENT_TOOL = 'reinstate_student'

type Input = z.input<typeof previewReinstateStudentSchema>

type PlannedEnrollment = {
  id: string
  plan: { id: string; name: string }
  class: { id: string; name: string }
  period: { id: string; name: string }
  endMonth: string | null
  // Montants absents quand les paiements sont coupés : le commit recalcule de toute façon.
  pricing?: {
    discount: number
    paid: number
    before: { totalAmount: number; remaining: number; writeOffAmount: number | null }
    after: { totalAmount: number; remaining: number }
  }
}

type PlannedStudent = {
  id: string
  name: string
  leftAt: string | null
  mode: 'undoDeparture' | 'reinstateOnly'
  // Dans le plan, pas seulement en avertissement : la carte de validation ne montre que lui.
  notResumed: ('meals' | 'childcare')[]
  enrollments: PlannedEnrollment[]
  nextStep: 'preview_enroll_family' | null
}

const defaultDeps = {
  readGw: mcpReadGateway,
  findEnrollments: (schoolId: string, studentId: string) =>
    findDepartureEnrollments(db, schoolId, studentId),
  restoredTotal: restoredDepartureTotal,
  countEnrolled: classPeriodGateway.countEnrolled,
  regionalSettings: getSchoolRegionalSettings,
}

function remaining(totalAmount: number, paid: number) {
  return Math.max(0, roundHalfUp(totalAmount - paid))
}

/**
 * `preview_reinstate_student` : prépare la réintégration d'élèves archivés, sans rien écrire.
 *
 * Retour dans la période quittée (`undoDeparture`) : l'inscription que le départ a clôturée
 * est rouverte — `ACTIVE`, sans mois de fin, total de l'année rétabli, abandon de reste annulé,
 * place en classe reprise. L'aperçu donne le reste dû avant et après.
 *
 * Période terminée, ou aucune inscription clôturée (`reinstateOnly`) : l'élève redevient
 * actif et `nextStep` renvoie vers une nouvelle inscription.
 *
 * Repas et garderie arrêtés au départ ne reprennent pas : l'aperçu le signale.
 */
export async function previewReinstateStudent(scope: DraftScope, input: Input, deps = defaultDeps) {
  const parsed = previewReinstateStudentSchema.safeParse(input)
  if (!parsed.success) return 'validationError' as const
  const { schoolId, paymentsEnabled } = scope
  const studentIds = [...new Set(parsed.data.studentIds)]
  const warnings: McpFinding[] = []
  const blockers: McpFinding[] = []

  const archived = await deps.readGw.findArchivedStudentsByIds(schoolId, studentIds)
  const missing = studentIds.filter((id) => !archived.some((student) => student.id === id))
  if (missing.length > 0) {
    // Un identifiant d'une autre école se confond avec un identifiant inconnu.
    const active = await deps.readGw.findStudentIdentities(schoolId, missing)
    for (const id of missing) {
      const found = active.find((student) => student.id === id)
      blockers.push(
        found
          ? {
              field: 'studentIds',
              value: `${found.person.name} ${found.person.lastname}`,
              reason: 'alreadyActive',
            }
          : { field: 'studentIds', value: id, reason: 'notFound' }
      )
    }
    return blockedPreview([], warnings, blockers)
  }

  const { currency, timeZone } = await deps.regionalSettings(schoolId)
  const today = schoolToday(timeZone)
  const seats = new Map<string, { name: string; capacity: number; wanted: number }>()
  const students: PlannedStudent[] = []

  for (const id of studentIds) {
    const student = archived.find((row) => row.id === id)
    if (!student) continue
    const name = `${student.person.name} ${student.person.lastname}`
    const enrollments = (await deps.findEnrollments(schoolId, id)).map((enrollment) => ({
      ...enrollment,
      period: enrollment.classAssignments[0]?.classPeriod.period ?? null,
    }))
    const open = enrollments.filter((enrollment) => enrollment.status !== 'COMPLETED')
    const reopenable = reopenableDepartures(
      enrollments.filter((enrollment) => enrollment.status === 'COMPLETED'),
      today,
      new Set(open.flatMap(({ period }) => (period ? [period.id] : [])))
    )

    const planned: PlannedEnrollment[] = []
    for (const enrollment of reopenable) {
      const assignment = enrollment.classAssignments[0]
      const { classPeriod } = assignment
      const where = `${name} · ${classPeriod.name}`

      if (!classPeriod.isActive) {
        blockers.push({ field: 'studentIds', value: where, reason: 'classArchived' })
      } else if (assignment.endAt !== null) {
        const seat = seats.get(classPeriod.id) ?? {
          name: classPeriod.name,
          capacity: classPeriod.capacity,
          wanted: 0,
        }
        seat.wanted += 1
        seats.set(classPeriod.id, seat)
      }
      if (!enrollment.plan.isActive) {
        warnings.push({ field: 'studentIds', value: where, reason: 'planArchived' })
      }
      if (enrollment.writeOffAmount !== null) {
        warnings.push({ field: 'studentIds', value: where, reason: 'writeOffCancelled' })
      }

      const entry: PlannedEnrollment = {
        id: enrollment.id,
        plan: { id: enrollment.plan.id, name: enrollment.plan.name },
        class: { id: classPeriod.id, name: classPeriod.name },
        period: { id: classPeriod.period.id, name: classPeriod.period.name },
        endMonth: startMonthFromDate(enrollment.endMonth),
      }
      const totalAmount = await deps.restoredTotal(schoolId, enrollment)
      if (typeof totalAmount === 'string') {
        blockers.push({ field: 'studentIds', value: where, reason: totalAmount })
      } else {
        const paid = paidOnDepartureEnrollment(enrollment)
        if (paid > totalAmount) {
          blockers.push({ field: 'studentIds', value: where, reason: 'totalBelowPaid' })
        }
        if (paymentsEnabled) {
          const previous = toNumber(enrollment.totalAmount)
          entry.pricing = {
            discount: toNumber(enrollment.discount),
            paid,
            before: {
              totalAmount: previous,
              remaining: remaining(previous, paid),
              writeOffAmount: toNumberOrNull(enrollment.writeOffAmount),
            },
            after: { totalAmount, remaining: remaining(totalAmount, paid) },
          }
        }
      }
      planned.push(entry)
    }

    const notResumed: PlannedStudent['notResumed'] = []
    if (student.mealAccounts.length > 0) {
      notResumed.push('meals')
      warnings.push({ field: 'studentIds', value: name, reason: 'mealsNotResumed' })
    }
    if (student.childcareSubscriptions.some((subscription) => subscription.endMonth !== null)) {
      notResumed.push('childcare')
      warnings.push({ field: 'studentIds', value: name, reason: 'childcareNotResumed' })
    }

    // Une inscription encore ouverte sur une période en cours (départ antérieur à la clôture
    // des inscriptions) suffit au retour : rien à réinscrire.
    const stillEnrolled = open.some(
      ({ period }) => period !== null && period.endAt.toISOString().slice(0, 10) >= today
    )
    students.push({
      id,
      name,
      leftAt: student.leftAt?.toISOString() ?? null,
      mode: planned.length > 0 ? 'undoDeparture' : 'reinstateOnly',
      notResumed,
      enrollments: planned,
      nextStep: planned.length > 0 || stillEnrolled ? null : 'preview_enroll_family',
    })
  }

  for (const [classPeriodId, seat] of seats) {
    // `checkCapacity` répond pour une place : on lui présente la classe une fois les
    // autres retours du brouillon assis.
    const enrolled = await deps.countEnrolled(schoolId, classPeriodId)
    if (checkCapacity(seat.capacity, enrolled + seat.wanted - 1) !== 'OK') {
      blockers.push({ field: 'studentIds', value: seat.name, reason: 'classFull' })
    }
  }
  if (blockers.length > 0) return blockedPreview([], warnings, blockers)

  const resolved = {
    tool: REINSTATE_STUDENT_TOOL,
    ...(paymentsEnabled ? { currency } : {}),
    students,
  }
  return saveDraftPreview(scope, REINSTATE_STUDENT_TOOL, resolved, [], warnings, blockers)
}
