import { z } from 'zod'
import { roundHalfUp } from '@/lib/decimal'
import { syncOpenAttendanceRosters } from '@/use-cases/attendance/attendance-roster'
import { undoStudentDeparture } from '@/use-cases/students/reinstate-student'
import { claimResolved, commitInTransaction } from './claim-draft'
import type { DraftScope } from './draft-scope'
import { REINSTATE_STUDENT_TOOL } from './preview-reinstate-student'
import type { commitDraftSchema } from './schemas'

const namedRef = z.object({ id: z.string(), name: z.string() })

const resolvedSchema = z.object({
  students: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      mode: z.enum(['undoDeparture', 'reinstateOnly']),
      enrollments: z.array(
        z.object({
          id: z.string(),
          class: namedRef,
          pricing: z
            .object({
              paid: z.number(),
              before: z.object({ totalAmount: z.number() }),
              after: z.object({ totalAmount: z.number() }),
            })
            .optional(),
        })
      ),
      nextStep: z.string().nullable(),
    })
  ),
})

type Input = z.infer<typeof commitDraftSchema>

const COMMIT_BASE_TIMEOUT_MS = 5_000
const COMMIT_TIMEOUT_PER_STUDENT_MS = 500

const defaultDeps = { undoDeparture: undoStudentDeparture, syncRosters: syncOpenAttendanceRosters }

/**
 * `commit_reinstate_student` : réintègre les élèves du plan validé et rouvre les inscriptions
 * que leur départ avait clôturées (`undoStudentDeparture`), d'un seul tenant.
 *
 * Le total rétabli et l'encaissé sont relus ici, sous le verrou de la famille débitrice : un
 * montant qui ne correspond plus à l'aperçu validé — formule retarifée, paiement encaissé ou
 * annulé, inscription modifiée — périme le plan (`staleDraft`), comme un élève réintégré
 * entre-temps. Le reste dû affiché sur la carte est donc celui qui est écrit.
 *
 * Après l'écriture, l'élève rejoint les appels encore ouverts de sa classe à partir
 * d'aujourd'hui ; les appels passés se corrigent par `preview_record_attendance`.
 */
export async function commitReinstateStudent(scope: DraftScope, input: Input, deps = defaultDeps) {
  const { schoolId, userId, paymentsEnabled } = scope
  const claim = await claimResolved(scope, REINSTATE_STUDENT_TOOL, input, resolvedSchema)
  if (claim.done) return claim.value
  const { draftId } = claim
  const students = [...claim.resolved.students].sort((a, b) => a.id.localeCompare(b.id))

  const committed = await commitInTransaction(
    schoolId,
    draftId,
    async (tx) => {
      const written = []
      for (const student of students) {
        const undone = await deps.undoDeparture(tx, {
          schoolId,
          studentId: student.id,
          enrollmentIds: student.enrollments.map((enrollment) => enrollment.id),
        })
        if (undone === 'notFound' || undone === 'departureNotFound') return 'staleDraft' as const
        if (typeof undone === 'string') return undone

        const enrollments = []
        for (const planned of student.enrollments) {
          const reopened = undone.enrollments.find((enrollment) => enrollment.id === planned.id)
          if (!reopened) return 'staleDraft' as const
          if (
            planned.pricing &&
            (planned.pricing.after.totalAmount !== reopened.totalAmount ||
              planned.pricing.before.totalAmount !== reopened.previousTotalAmount ||
              planned.pricing.paid !== reopened.paid)
          ) {
            return 'staleDraft' as const
          }
          enrollments.push({
            id: planned.id,
            class: planned.class,
            ...(paymentsEnabled
              ? {
                  totalAmount: reopened.totalAmount,
                  remaining: Math.max(0, roundHalfUp(reopened.totalAmount - reopened.paid)),
                }
              : {}),
          })
        }
        written.push({
          id: student.id,
          name: student.name,
          mode: student.mode,
          enrollments,
          nextStep: student.nextStep,
        })
      }
      return { students: written }
    },
    { timeout: COMMIT_BASE_TIMEOUT_MS + students.length * COMMIT_TIMEOUT_PER_STUDENT_MS }
  )
  if (typeof committed === 'string') return committed

  await deps.syncRosters({
    schoolId,
    actorId: userId,
    enrollmentIds: committed.students.flatMap((student) =>
      student.enrollments.map((enrollment) => enrollment.id)
    ),
  })
  return committed
}
