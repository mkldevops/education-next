// @vitest-environment node

import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { schoolToday } from '@/domain/school-date'
import type { PrismaClient } from '@/generated/prisma/client'
import { ATTENDANCE_ENABLED_CONFIG_KEY } from '@/lib/attendance-config'
import { createUnguardedArchivedClient, db } from '@/lib/db'
import { archiveStudent } from '@/use-cases/students/archive-student'
import { undoStudentDeparture } from '@/use-cases/students/reinstate-student'
import { commitMergeFamilies } from './commit-merge-families'
import { commitRecordAttendance } from './commit-record-attendance'
import { commitReinstateStudent } from './commit-reinstate-student'
import { commitUpdateEnrollment } from './commit-update-enrollment'
import type { DraftScope } from './draft-scope'
import { findStudentsFromMcp } from './find-students'
import { previewMergeFamilies } from './preview-merge-families'
import { previewRecordAttendance } from './preview-record-attendance'
import { previewReinstateStudent } from './preview-reinstate-student'
import { previewUpdateEnrollment } from './preview-update-enrollment'

const databaseUrl = process.env.DATABASE_URL
const DAY_MS = 86_400_000
const noMeals = async () => {}
const noMealSync = async () => 'OK' as const

// L'aperçu lit le jour réel de l'école : la période entoure aujourd'hui, quel qu'il soit.
const today = schoolToday('Europe/Paris')
const todayStart = new Date(`${today}T00:00:00.000Z`)
const dayAt = (offset: number) =>
  new Date(todayStart.getTime() + offset * DAY_MS).toISOString().slice(0, 10)
const periodStart = new Date(Date.UTC(todayStart.getUTCFullYear(), todayStart.getUTCMonth() - 3, 1))
const periodEnd = new Date(
  Date.UTC(periodStart.getUTCFullYear(), periodStart.getUTCMonth() + 10, 0)
)
const secondMonth = new Date(
  Date.UTC(periodStart.getUTCFullYear(), periodStart.getUTCMonth() + 1, 1)
)
const LEFT_AT = new Date(todayStart.getTime() - 20 * DAY_MS + 10 * 3_600_000)
const LEFT_MONTH = LEFT_AT.toISOString().slice(0, 7)

let raw: PrismaClient
let scope: DraftScope
let otherScope: DraftScope
let planId: string
let classPeriodId: string

it("n'est jamais ignoré silencieusement en intégration continue", () => {
  expect(Boolean(process.env.CI) && !databaseUrl).toBe(false)
})

/**
 * Retour d'un élève archivé par l'assistant : 1 000 € en 10 mensualités de 100 €. Le départ
 * clôt l'inscription et coupe son total ; la réintégration doit rendre la ligne d'avant.
 */
describe.skipIf(!databaseUrl)('reinstating an archived student through the MCP tools', () => {
  beforeAll(async () => {
    raw = createUnguardedArchivedClient()
    const suffix = randomUUID()
    const scopes: DraftScope[] = []
    for (const name of ['reinstate', 'reinstate-other']) {
      const school = await raw.school.create({
        data: { name: `${name} ${suffix}`, slug: `${name}-${suffix}` },
      })
      const admin = await raw.user.create({ data: { email: `${name}-${suffix}@test.invalid` } })
      await raw.config.create({
        data: {
          schoolId: school.id,
          name: ATTENDANCE_ENABLED_CONFIG_KEY,
          value: 'true',
          valueType: 'BOOLEAN',
        },
      })
      scopes.push({
        schoolId: school.id,
        userId: admin.id,
        owner: { kind: 'ADMIN_SESSION', userId: admin.id },
        paymentsEnabled: true,
      })
    }
    ;[scope, otherScope] = scopes
    const { schoolId } = scope
    planId = (
      await raw.plan.create({
        data: {
          schoolId,
          name: 'Annuel',
          amount: 1000,
          paymentSchedule: {
            mode: 'MONTHLY',
            firstMonth: periodStart.getUTCMonth() + 1,
            count: 10,
            dueDay: 5,
          },
        },
      })
    ).id
    const period = await raw.period.create({
      data: { schoolId, name: 'En cours', startAt: periodStart, endAt: periodEnd },
    })
    const level = await raw.level.create({ data: { schoolId, name: 'CP' } })
    classPeriodId = (
      await raw.classPeriod.create({
        data: { schoolId, name: 'CP A', capacity: 20, levelId: level.id, periodId: period.id },
      })
    ).id
  }, 60_000)

  afterAll(async () => {
    if (!raw) return
    for (const current of [scope, otherScope]) {
      if (!current) continue
      const where = { schoolId: current.schoolId }
      await raw.mcpDraft.deleteMany({ where })
      await raw.attendanceEntry.deleteMany({ where })
      await raw.attendanceSession.deleteMany({ where })
      await raw.payment.deleteMany({ where })
      await raw.classAssignment.deleteMany({ where })
      await raw.enrollment.deleteMany({ where })
      await raw.classPeriod.deleteMany({ where })
      await raw.level.deleteMany({ where })
      await raw.period.deleteMany({ where })
      await raw.plan.deleteMany({ where })
      await raw.student.deleteMany({ where })
      await raw.familyPerson.deleteMany({ where })
      await raw.person.deleteMany({ where })
      await raw.family.deleteMany({ where })
      await raw.config.deleteMany({ where })
      await raw.school.deleteMany({ where: { id: current.schoolId } })
      await raw.user.delete({ where: { id: current.userId } })
    }
    await raw.$disconnect()
  }, 60_000)

  async function seedFamily(name: string) {
    const { schoolId, userId } = scope
    return (await raw.family.create({ data: { schoolId, name, createdById: userId } })).id
  }

  async function seedStudent(
    name: string,
    options: {
      familyId?: string
      paid?: number
      pricing?: {
        discount?: number
        totalAmount: number
        startMonth?: Date
        firstInstallmentAmount?: number
      }
    } = {}
  ) {
    const { schoolId } = scope
    const familyId = options.familyId ?? (await seedFamily(`Famille ${name}`))
    const person = await raw.person.create({ data: { schoolId, name, lastname: 'KARIM' } })
    await raw.familyPerson.create({
      data: { schoolId, familyId, personId: person.id, relationType: 'OTHER' },
    })
    const student = await raw.student.create({ data: { schoolId, personId: person.id } })
    const enrollment = await raw.enrollment.create({
      data: {
        schoolId,
        studentId: student.id,
        planId,
        status: 'ACTIVE',
        ...(options.pricing ?? { totalAmount: 1000 }),
      },
    })
    const assignment = await raw.classAssignment.create({
      data: { schoolId, enrollmentId: enrollment.id, classPeriodId, startAt: periodStart },
    })
    if (options.paid) {
      await raw.payment.create({
        data: {
          schoolId,
          familyId,
          enrollmentId: enrollment.id,
          amount: options.paid,
          method: 'CASH',
          paidAt: new Date(periodStart.getTime() + 9 * DAY_MS),
        },
      })
    }
    return {
      studentId: student.id,
      enrollmentId: enrollment.id,
      assignmentId: assignment.id,
      familyId,
    }
  }

  async function readState(seed: {
    studentId: string
    enrollmentId: string
    assignmentId: string
  }) {
    const { schoolId } = scope
    const [student, enrollment, assignment] = await Promise.all([
      raw.student.findUniqueOrThrow({ where: { id: seed.studentId } }),
      raw.enrollment.findUniqueOrThrow({
        where: { id_schoolId: { id: seed.enrollmentId, schoolId } },
      }),
      raw.classAssignment.findUniqueOrThrow({ where: { id: seed.assignmentId } }),
    ])
    return {
      isActive: student.isActive,
      leftAt: student.leftAt,
      status: enrollment.status,
      endMonth: enrollment.endMonth?.toISOString().slice(0, 7) ?? null,
      totalAmount: Number(enrollment.totalAmount),
      writeOffAmount: enrollment.writeOffAmount === null ? null : Number(enrollment.writeOffAmount),
      writeOffReason: enrollment.writeOffReason,
      assignmentEndAt: assignment.endAt,
    }
  }

  const back = {
    isActive: true,
    leftAt: null,
    status: 'ACTIVE',
    endMonth: null,
    writeOffAmount: null,
    writeOffReason: null,
    assignmentEndAt: null,
  }

  async function confirmed<
    T extends { draftId: string | null; checksum: string | null; plan: unknown },
  >(result: T | string) {
    if (typeof result === 'string') throw new Error(result)
    const { draftId, checksum, plan } = result
    if (!draftId || !checksum || !plan) throw new Error(JSON.stringify(result))
    return {
      ...result,
      plan: plan as NonNullable<T['plan']>,
      confirmation: { draftId, checksum },
    }
  }

  async function reinstate(studentIds: string[]) {
    const draft = await confirmed(await previewReinstateStudent(scope, { studentIds }))
    return { draft, result: await commitReinstateStudent(scope, draft.confirmation) }
  }

  async function openCall(day: string, status: 'DRAFT' | 'VALIDATED', studentIds: string[] = []) {
    const { schoolId, userId } = scope
    const session = await raw.attendanceSession.create({
      data: {
        schoolId,
        classPeriodId,
        occurrenceKey: 'daily',
        occurredOn: new Date(`${day}T00:00:00.000Z`),
        status,
        createdById: userId,
        updatedById: userId,
        ...(status === 'VALIDATED' ? { validatedAt: new Date() } : {}),
      },
    })
    await raw.attendanceEntry.createMany({
      data: studentIds.map((studentId) => ({
        schoolId,
        attendanceSessionId: session.id,
        studentId,
        studentName: 'KARIM Karima',
        status: 'ABSENT' as const,
        updatedById: userId,
      })),
    })
    return session.id
  }

  it('gives back the enrollment a departure closed, the remainder kept', async () => {
    const seed = await seedStudent('Keep', { paid: 150 })
    expect(
      await archiveStudent(
        { schoolId: scope.schoolId, studentId: seed.studentId, endMonth: LEFT_MONTH },
        noMeals,
        LEFT_AT
      )
    ).toBe('OK')
    const left = await readState(seed)
    expect(left).toMatchObject({ isActive: false, status: 'COMPLETED', endMonth: LEFT_MONTH })
    expect(left.totalAmount).toBeLessThan(1000)
    expect(left.assignmentEndAt).toEqual(LEFT_AT)

    const { draft, result } = await reinstate([seed.studentId])

    expect(draft.plan.students[0]).toMatchObject({
      mode: 'undoDeparture',
      nextStep: null,
      enrollments: [
        {
          id: seed.enrollmentId,
          endMonth: LEFT_MONTH,
          pricing: {
            paid: 150,
            before: {
              totalAmount: left.totalAmount,
              remaining: left.totalAmount - 150,
              writeOffAmount: null,
            },
            after: { totalAmount: 1000, remaining: 850 },
          },
        },
      ],
    })
    expect(result).toMatchObject({
      students: [{ id: seed.studentId, enrollments: [{ totalAmount: 1000, remaining: 850 }] }],
    })
    expect(await readState(seed)).toEqual({ ...back, totalAmount: 1000 })
    expect(await commitReinstateStudent(scope, draft.confirmation)).toEqual(result)
  })

  it('cancels the write-off of a departure and restores the whole total', async () => {
    const seed = await seedStudent('WriteOff', { paid: 150 })
    await archiveStudent(
      {
        schoolId: scope.schoolId,
        studentId: seed.studentId,
        endMonth: LEFT_MONTH,
        remainder: 'writeOff',
        reason: 'Déménagement',
      },
      noMeals,
      LEFT_AT
    )
    const left = await readState(seed)
    expect(left).toMatchObject({ totalAmount: 150, writeOffReason: 'Déménagement' })
    expect(left.writeOffAmount).toBeGreaterThan(0)

    const { draft } = await reinstate([seed.studentId])

    expect(draft.warnings).toContainEqual(expect.objectContaining({ reason: 'writeOffCancelled' }))
    expect(await readState(seed)).toEqual({ ...back, totalAmount: 1000 })
  })

  it('restores a total priced from a start month, a reduced first month and a discount', async () => {
    const seed = await seedStudent('Arrival', {
      pricing: {
        discount: 100,
        totalAmount: 750,
        startMonth: secondMonth,
        firstInstallmentAmount: 50,
      },
    })
    await archiveStudent(
      { schoolId: scope.schoolId, studentId: seed.studentId, endMonth: LEFT_MONTH },
      noMeals,
      LEFT_AT
    )
    expect((await readState(seed)).totalAmount).toBeLessThan(750)

    await reinstate([seed.studentId])

    expect(await readState(seed)).toEqual({ ...back, totalAmount: 750 })
  })

  it('reads, reinstates and marks no student of another school', async () => {
    const seed = await seedStudent('Tenant')
    await archiveStudent(
      { schoolId: scope.schoolId, studentId: seed.studentId, endMonth: LEFT_MONTH },
      noMeals,
      LEFT_AT
    )
    const left = await readState(seed)
    const callId = await openCall(dayAt(-30), 'VALIDATED')

    expect(
      await findStudentsFromMcp(otherScope, { query: 'Tenant', includeArchived: true })
    ).toEqual([])
    expect(
      await previewReinstateStudent(otherScope, { studentIds: [seed.studentId] })
    ).toMatchObject({
      draftId: null,
      blockers: [{ field: 'studentIds', value: seed.studentId, reason: 'notFound' }],
    })
    expect(
      await db.$transaction((tx) =>
        undoStudentDeparture(tx, {
          schoolId: otherScope.schoolId,
          studentId: seed.studentId,
          enrollmentIds: [seed.enrollmentId],
        })
      )
    ).toBe('notFound')
    expect(
      await previewRecordAttendance(otherScope, {
        studentIds: [seed.studentId],
        dates: [dayAt(-30)],
        status: 'PRESENT',
        classPeriodId,
      })
    ).toMatchObject({
      draftId: null,
      blockers: [{ field: 'studentIds', value: seed.studentId, reason: 'unknownStudent' }],
    })

    // Un brouillon de l'école A reste introuvable sous le scope de l'école B.
    const draft = await confirmed(
      await previewReinstateStudent(scope, { studentIds: [seed.studentId] })
    )
    expect(await commitReinstateStudent(otherScope, draft.confirmation)).toBe('draftNotFound')

    // De même pour des présences : rejoué par l'école B, le brouillon n'écrit rien.
    const present = await seedStudent('Voisin')
    const attendance = await confirmed(
      await previewRecordAttendance(scope, {
        studentIds: [present.studentId],
        dates: [dayAt(-30)],
        status: 'PRESENT',
      })
    )
    expect(attendance.plan).toMatchObject({
      calls: [{ sessionId: callId, students: [{ id: present.studentId, from: null }] }],
    })
    expect(
      await commitRecordAttendance(otherScope, attendance.confirmation, { syncMeals: noMealSync })
    ).toBe('draftNotFound')

    expect(await readState(seed)).toEqual(left)
    expect(await raw.mcpDraft.count({ where: { schoolId: otherScope.schoolId } })).toBe(0)
    expect(await raw.attendanceEntry.count({ where: { attendanceSessionId: callId } })).toBe(0)
  })

  it('refuses a return whose payments moved since the preview', async () => {
    const { schoolId } = scope
    const seed = await seedStudent('Encaisse', { paid: 300 })
    await archiveStudent(
      { schoolId, studentId: seed.studentId, endMonth: LEFT_MONTH },
      noMeals,
      LEFT_AT
    )
    const left = await readState(seed)

    const draft = await confirmed(
      await previewReinstateStudent(scope, { studentIds: [seed.studentId] })
    )
    expect(draft.plan).toMatchObject({
      students: [{ enrollments: [{ pricing: { paid: 300, after: { remaining: 700 } } }] }],
    })
    await raw.payment.create({
      data: {
        schoolId,
        familyId: seed.familyId,
        enrollmentId: seed.enrollmentId,
        amount: 100,
        method: 'CASH',
        paidAt: new Date(),
      },
    })

    expect(await commitReinstateStudent(scope, draft.confirmation)).toBe('staleDraft')
    expect(await readState(seed)).toEqual(left)

    // Un nouvel aperçu repart de l'encaissé à jour.
    const { draft: fresh, result } = await reinstate([seed.studentId])
    expect(fresh.plan).toMatchObject({
      students: [{ enrollments: [{ pricing: { paid: 400, after: { remaining: 600 } } }] }],
    })
    expect(result).toMatchObject({
      students: [{ enrollments: [{ totalAmount: 1000, remaining: 600 }] }],
    })
  })

  it('refuses to overwrite a presence entered since the preview', async () => {
    const { schoolId, userId } = scope
    const listed = await seedStudent('Inscrit')
    const missing = await seedStudent('Oublie')
    const day = dayAt(-21)
    const callId = await openCall(day, 'DRAFT', [listed.studentId])
    const request = {
      studentIds: [listed.studentId, missing.studentId],
      dates: [day],
      status: 'PRESENT' as const,
    }
    const entriesOf = async () =>
      (
        await raw.attendanceEntry.findMany({
          where: { schoolId, attendanceSessionId: callId },
          orderBy: { studentName: 'asc' },
        })
      ).map((entry) => ({ studentId: entry.studentId, status: entry.status }))
    const commit = (confirmation: { draftId: string; checksum: string }) =>
      commitRecordAttendance(scope, confirmation, { syncMeals: noMealSync })

    // L'enseignant corrige la ligne après l'aperçu : sa saisie n'est pas écrasée.
    const first = await confirmed(await previewRecordAttendance(scope, request))
    expect(first.plan).toMatchObject({
      calls: [
        {
          students: [
            { id: listed.studentId, from: 'ABSENT' },
            { id: missing.studentId, from: null },
          ],
        },
      ],
    })
    await raw.attendanceEntry.updateMany({
      where: { schoolId, attendanceSessionId: callId, studentId: listed.studentId },
      data: { status: 'LATE', lateMinutes: 10 },
    })
    expect(await commit(first.confirmation)).toBe('staleDraft')
    expect(await entriesOf()).toEqual([{ studentId: listed.studentId, status: 'LATE' }])

    // L'élève à ajouter rejoint la liste après l'aperçu : même refus.
    const second = await confirmed(await previewRecordAttendance(scope, request))
    await raw.attendanceEntry.create({
      data: {
        schoolId,
        attendanceSessionId: callId,
        studentId: missing.studentId,
        studentName: 'KARIM Oublie',
        status: 'ABSENT',
        updatedById: userId,
      },
    })
    expect(await commit(second.confirmation)).toBe('staleDraft')
    expect(await entriesOf()).toEqual([
      { studentId: listed.studentId, status: 'LATE' },
      { studentId: missing.studentId, status: 'ABSENT' },
    ])

    // Un aperçu refait sur l'état courant s'écrit.
    const third = await confirmed(await previewRecordAttendance(scope, request))
    expect(await commit(third.confirmation)).toMatchObject({
      calls: [{ students: [{ added: false }, { added: false }] }],
    })
    expect(await entriesOf()).toEqual([
      { studentId: listed.studentId, status: 'PRESENT' },
      { studentId: missing.studentId, status: 'PRESENT' },
    ])
  })

  it('replays the request: find, reinstate, gather the family, discount, attendance', async () => {
    const { schoolId, userId } = scope
    const karimaFamilyId = await seedFamily('Famille de Karima')
    const karima = await seedStudent('Karima', {
      familyId: karimaFamilyId,
      pricing: { discount: 1000, totalAmount: 0 },
    })
    const formerFamilyId = await seedFamily('Famille partie')
    const nahla = await seedStudent('Nahla', { familyId: formerFamilyId })
    const mouhammad = await seedStudent('Mouhammad', { familyId: formerFamilyId })
    for (const seed of [nahla, mouhammad]) {
      await archiveStudent(
        { schoolId, studentId: seed.studentId, endMonth: LEFT_MONTH },
        noMeals,
        LEFT_AT
      )
    }
    const saturdays = [dayAt(-14), dayAt(-7)]
    const pastCalls = [
      await openCall(saturdays[0], 'VALIDATED', [karima.studentId]),
      await openCall(saturdays[1], 'VALIDATED', [karima.studentId]),
    ]
    const todayCall = await openCall(today, 'DRAFT', [karima.studentId])

    // 1. Retrouver : la recherche par défaut ne voit que Karima.
    const active = await findStudentsFromMcp(scope, { query: 'Nahla' })
    expect(active).toEqual([])
    const archived = []
    for (const query of ['Nahla Karim', 'Mouhammad Karim']) {
      const found = await findStudentsFromMcp(scope, { query, includeArchived: true })
      if (typeof found === 'string') throw new Error(found)
      archived.push(...found.filter((student) => student.archived))
    }
    expect(archived.map((student) => student.id)).toEqual([nahla.studentId, mouhammad.studentId])
    expect(archived[0]).toMatchObject({
      leftAt: LEFT_AT.toISOString().slice(0, 10),
      families: [{ id: formerFamilyId }],
      enrollments: [{ status: 'COMPLETED', endMonth: LEFT_MONTH, classes: [{ name: 'CP A' }] }],
    })

    // 2. Réintégrer : une seule validation pour les deux élèves.
    const { result: reinstated } = await reinstate(archived.map((student) => student.id))
    expect(reinstated).toMatchObject({
      students: [{ mode: 'undoDeparture' }, { mode: 'undoDeparture' }],
    })

    // 3. Réunir : leur famille rejoint celle de Karima.
    const merge = await confirmed(
      await previewMergeFamilies(scope, { sourceId: formerFamilyId, targetId: karimaFamilyId })
    )
    expect(await commitMergeFamilies(scope, merge.confirmation)).toMatchObject({ merged: true })

    // 4. Remise : celle de la sœur, lue sur son inscription.
    const sibling = await raw.enrollment.findUniqueOrThrow({
      where: { id_schoolId: { id: karima.enrollmentId, schoolId } },
    })
    for (const seed of [nahla, mouhammad]) {
      const update = await confirmed(
        await previewUpdateEnrollment(scope, {
          enrollmentId: seed.enrollmentId,
          discount: Number(sibling.discount),
        })
      )
      expect(typeof (await commitUpdateEnrollment(scope, update.confirmation))).toBe('object')
      expect(await readState(seed)).toEqual({ ...back, totalAmount: 0 })
    }

    // 5. Présences : aujourd'hui et les deux samedis précédents, appels validés compris.
    const studentIds = [karima.studentId, nahla.studentId, mouhammad.studentId]
    const attendance = await confirmed(
      await previewRecordAttendance(scope, {
        studentIds,
        dates: [...saturdays, today],
        status: 'PRESENT',
      })
    )
    expect(attendance.blockers).toEqual([])
    expect(
      attendance.warnings.filter((warning) => warning.reason === 'validatedCallCorrected')
    ).toHaveLength(2)
    const recorded = await commitRecordAttendance(scope, attendance.confirmation, {
      syncMeals: noMealSync,
    })
    expect(recorded).toMatchObject({
      status: 'PRESENT',
      updatedById: userId,
      calls: [{ callStatus: 'VALIDATED' }, { callStatus: 'VALIDATED' }, { callStatus: 'DRAFT' }],
    })

    const entries = await raw.attendanceEntry.findMany({
      where: {
        schoolId,
        attendanceSessionId: { in: [...pastCalls, todayCall] },
        studentId: { in: studentIds },
      },
    })
    expect(entries).toHaveLength(9)
    expect(entries.every((entry) => entry.status === 'PRESENT')).toBe(true)
    expect(entries.every((entry) => entry.updatedById === userId)).toBe(true)
    expect(
      entries
        .filter((entry) => entry.studentId === nahla.studentId)
        .map((entry) => entry.studentName)
    ).toEqual(['KARIM Nahla', 'KARIM Nahla', 'KARIM Nahla'])
    const sessions = await raw.attendanceSession.findMany({
      where: { schoolId, id: { in: pastCalls } },
    })
    expect(sessions.map((session) => session.status)).toEqual(['VALIDATED', 'VALIDATED'])
    expect(await raw.familyPerson.count({ where: { schoolId, familyId: karimaFamilyId } })).toBe(3)
  }, 60_000)
})
