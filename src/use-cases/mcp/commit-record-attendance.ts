import { z } from 'zod'
import { findRoster, rosterEntry } from '@/use-cases/attendance/attendance-roster'
import { recordStudentAttendance } from '@/use-cases/attendance/record-attendance-entry'
import { syncMealAbsencesFromAttendance } from '@/use-cases/meals/sync-meal-absences-from-attendance'
import { claimResolved, commitInTransaction } from './claim-draft'
import type { DraftScope } from './draft-scope'
import { RECORD_ATTENDANCE_TOOL } from './preview-record-attendance'
import type { commitDraftSchema } from './schemas'

const entryStatus = z.enum(['NOT_RECORDED', 'PRESENT', 'ABSENT', 'LATE'])

const resolvedSchema = z.object({
  status: entryStatus,
  lateMinutes: z.number().nullable(),
  calls: z.array(
    z.object({
      sessionId: z.string(),
      date: z.string(),
      class: z.object({ id: z.string(), name: z.string() }),
      callStatus: z.enum(['DRAFT', 'VALIDATED']),
      students: z.array(
        z.object({ id: z.string(), name: z.string(), from: entryStatus.nullable() })
      ),
    })
  ),
})

type Input = z.infer<typeof commitDraftSchema>

const COMMIT_BASE_TIMEOUT_MS = 5_000
const COMMIT_TIMEOUT_PER_ENTRY_MS = 100

const defaultDeps = { syncMeals: syncMealAbsencesFromAttendance }

/**
 * `commit_record_attendance` : écrit les présences du plan validé, par le même use case que
 * la page d'appel (`recordStudentAttendance`), signées de l'auteur.
 *
 * Chaque appel est verrouillé par une écriture conditionnelle sur son statut prévisualisé :
 * annulé, validé ou rouvert entre-temps, le plan est périmé (`staleDraft`). Un élève qui ne
 * figure plus dans la classe ce jour-là — archivé, déplacé — périme le plan de la même façon.
 * Corriger un appel validé recale ensuite les repas du jour, comme sa validation.
 */
export async function commitRecordAttendance(scope: DraftScope, input: Input, deps = defaultDeps) {
  const { schoolId, userId } = scope
  const claim = await claimResolved(scope, RECORD_ATTENDANCE_TOOL, input, resolvedSchema)
  if (claim.done) return claim.value
  const { draftId } = claim
  const { status, lateMinutes, calls } = claim.resolved
  const entryCount = calls.reduce((sum, call) => sum + call.students.length, 0)

  const committed = await commitInTransaction(
    schoolId,
    draftId,
    async (tx) => {
      for (const call of calls) {
        const occurredOn = new Date(`${call.date}T00:00:00.000Z`)
        const locked = await tx.attendanceSession.updateMany({
          where: {
            id: call.sessionId,
            schoolId,
            classPeriodId: call.class.id,
            occurredOn,
            status: call.callStatus,
          },
          data: { updatedById: userId },
        })
        if (locked.count !== 1) return 'staleDraft' as const

        const roster = await findRoster(tx, schoolId, call.class.id, occurredOn)
        for (const student of call.students) {
          const row = roster.find(
            ({ enrollment }) => enrollment.studentId === student.id && enrollment.student.isActive
          )
          if (!row) return 'staleDraft' as const
          const written = await recordStudentAttendance(tx, {
            schoolId,
            actorId: userId,
            sessionId: call.sessionId,
            studentId: student.id,
            studentName: rosterEntry(row).studentName,
            status,
            ...(status === 'LATE' && lateMinutes !== null ? { lateMinutes } : {}),
          })
          if (written === 'absenceReasonNotFound') return 'staleDraft' as const
        }
      }

      const entries = await tx.attendanceEntry.findMany({
        where: {
          schoolId,
          OR: calls.map((call) => ({
            attendanceSessionId: call.sessionId,
            studentId: { in: call.students.map((student) => student.id) },
          })),
        },
        select: { attendanceSessionId: true, studentId: true, updatedAt: true },
      })

      return {
        status,
        updatedById: userId,
        calls: calls.map((call) => ({
          sessionId: call.sessionId,
          date: call.date,
          class: call.class,
          callStatus: call.callStatus,
          students: call.students.map((student) => ({
            id: student.id,
            name: student.name,
            added: student.from === null,
            updatedAt:
              entries
                .find(
                  (entry) =>
                    entry.attendanceSessionId === call.sessionId && entry.studentId === student.id
                )
                ?.updatedAt.toISOString() ?? null,
          })),
        })),
      }
    },
    { timeout: COMMIT_BASE_TIMEOUT_MS + entryCount * COMMIT_TIMEOUT_PER_ENTRY_MS }
  )
  if (typeof committed === 'string') return committed

  // Après la transaction : le recalage ouvre la sienne. Un échec ne défait pas des présences
  // déjà écrites ; revalider l'appel depuis le tableau de bord relance le recalage.
  for (const call of calls) {
    if (call.callStatus !== 'VALIDATED') continue
    try {
      await deps.syncMeals({ schoolId, sessionId: call.sessionId, recordedById: userId })
    } catch (error) {
      console.error('[attendance] commitRecordAttendance meal sync', error)
    }
  }
  return committed
}
