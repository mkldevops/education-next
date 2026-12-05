import { z } from 'zod'
import { absenceReasonGateway } from '@/gateways/absence-reason-gateway'
import type { Prisma } from '@/generated/prisma/client'
import { db } from '@/lib/db'

export const attendanceEntryChangeSchema = z.object({
  status: z.enum(['NOT_RECORDED', 'PRESENT', 'ABSENT', 'LATE']),
  // Omitted fields preserve existing values for callers using the pre-R2 payload.
  lateMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  message: z.string().max(1000).nullable().optional(),
  absenceReasonId: z.uuid().nullable().optional(),
})

export type AttendanceEntryChange = z.infer<typeof attendanceEntryChangeSchema>

type EntryActor = { schoolId: string; actorId: string }

/**
 * Reason written with an entry: cleared as soon as the student is no longer absent, kept when the
 * caller does not mention it, snapshotted by label so renaming the reason never rewrites a call.
 */
async function resolveAbsenceReason(
  schoolId: string,
  status: AttendanceEntryChange['status'],
  absenceReasonId: string | null | undefined
) {
  if (status !== 'ABSENT') return { absenceReasonId: null, absenceReasonLabel: null }
  if (absenceReasonId === undefined) return {}
  if (absenceReasonId === null) return { absenceReasonId: null, absenceReasonLabel: null }
  const reason = await absenceReasonGateway.findActive(schoolId, absenceReasonId)
  if (!reason) return 'absenceReasonNotFound' as const
  return { absenceReasonId: reason.id, absenceReasonLabel: reason.label }
}

/**
 * Columns one attendance entry receives, for the call screen and the assistant alike: the author
 * is always written (`updatedById`, with `updatedAt` kept by Prisma), late minutes only survive
 * a `LATE` status, and a field left undefined keeps its stored value.
 */
async function entryWrite(scope: EntryActor, change: AttendanceEntryChange) {
  const reason = await resolveAbsenceReason(scope.schoolId, change.status, change.absenceReasonId)
  if (reason === 'absenceReasonNotFound') return reason
  return {
    status: change.status,
    ...reason,
    updatedById: scope.actorId,
    ...(change.status === 'LATE'
      ? change.lateMinutes === undefined
        ? {}
        : { lateMinutes: change.lateMinutes }
      : { lateMinutes: null }),
    ...(change.message === undefined ? {} : { message: change.message }),
  }
}

/**
 * Sets one existing entry of a call. The session is neither read nor checked here: the caller
 * has already authorized the operator on it and refused a cancelled call. A validated call
 * stays editable — the correction is traced by `updatedById` / `updatedAt`.
 */
export async function updateAttendanceEntry(
  input: EntryActor & { sessionId: string; entryId: string } & AttendanceEntryChange,
  client: Prisma.TransactionClient = db
) {
  const { schoolId, actorId, sessionId, entryId, ...change } = input
  const data = await entryWrite({ schoolId, actorId }, change)
  if (data === 'absenceReasonNotFound') return data
  const updated = await client.attendanceEntry.updateMany({
    where: { id: entryId, attendanceSessionId: sessionId, schoolId },
    data,
  })
  return updated.count === 1 ? ('OK' as const) : ('notFound' as const)
}

/**
 * Sets the entry of one student on a call, creating it when the student was not on the list
 * (reinstated after the call was opened). Same columns as `updateAttendanceEntry`; the caller
 * owns the transaction, the session lock and the check that the student belongs to the class.
 */
export async function recordStudentAttendance(
  client: Prisma.TransactionClient,
  input: EntryActor & {
    sessionId: string
    studentId: string
    studentName: string
  } & AttendanceEntryChange
) {
  const { schoolId, actorId, sessionId, studentId, studentName, ...change } = input
  const data = await entryWrite({ schoolId, actorId }, change)
  if (data === 'absenceReasonNotFound') return data
  const updated = await client.attendanceEntry.updateMany({
    where: { attendanceSessionId: sessionId, studentId, schoolId },
    data,
  })
  if (updated.count === 1) return 'updated' as const
  await client.attendanceEntry.create({
    data: { ...data, schoolId, attendanceSessionId: sessionId, studentId, studentName },
  })
  return 'added' as const
}
