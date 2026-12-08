import type { z } from 'zod'
import { attendanceRosterWindow } from '@/domain/attendance-session'
import { readsAsOptedIn } from '@/domain/feature-flags'
import type { McpFinding } from '@/domain/mcp-draft'
import { configGateway } from '@/gateways/config-gateway'
import { mcpReadGateway } from '@/gateways/mcp-read-gateway'
import { ATTENDANCE_ENABLED_CONFIG_KEY } from '@/lib/attendance-config'
import { blockedPreview, saveDraftPreview } from './draft-response'
import type { DraftScope } from './draft-scope'
import { previewRecordAttendanceSchema } from './schemas'

export const RECORD_ATTENDANCE_TOOL = 'record_attendance'

type Input = z.input<typeof previewRecordAttendanceSchema>

type EntryStatus = 'NOT_RECORDED' | 'PRESENT' | 'ABSENT' | 'LATE'

type PlannedCall = {
  sessionId: string
  date: string
  class: { id: string; name: string }
  callStatus: 'DRAFT' | 'VALIDATED'
  // `from` nul : l'élève ne figurait pas sur la liste de l'appel, il y est ajouté.
  students: { id: string; name: string; from: EntryStatus | null }[]
}

// Ce que le plan laisse de côté. Dans le plan, pas seulement en avertissement : la carte de
// validation ne montre que lui.
type NotRecorded = {
  where: string
  reason: 'studentNotInClass' | 'noCallOnDate' | 'callCancelled'
}

function utcDay(value: string) {
  return new Date(`${value}T00:00:00.000Z`)
}

function dayOf(date: Date) {
  return date.toISOString().slice(0, 10)
}

/**
 * `preview_record_attendance` : pose le statut d'élèves nommés sur les appels déjà ouverts de
 * leur classe, aux jours demandés, sans rien écrire.
 *
 * La classe d'un élève un jour donné suit la règle de la liste d'appel (`findRoster`) :
 * affectation commencée au plus tard ce jour-là, pas terminée avant, inscription active.
 * Un élève réintégré retrouve donc les appels ouverts pendant son absence, et y est ajouté
 * s'il n'y figurait pas. Un appel validé se corrige ; un appel annulé ou jamais ouvert est
 * signalé et laissé tel quel — ouvrir un appel reste une action du tableau de bord.
 */
export async function previewRecordAttendance(
  scope: DraftScope,
  input: Input,
  readGw = mcpReadGateway,
  configGw = configGateway
) {
  const parsed = previewRecordAttendanceSchema.safeParse(input)
  if (!parsed.success) return 'validationError' as const
  const { schoolId } = scope
  const config = await configGw.get(schoolId, ATTENDANCE_ENABLED_CONFIG_KEY)
  if (!readsAsOptedIn(config?.value)) return 'notConfigured' as const

  const { status, classPeriodId } = parsed.data
  const lateMinutes = status === 'LATE' ? (parsed.data.lateMinutes ?? null) : null
  const studentIds = [...new Set(parsed.data.studentIds)]
  const dates = [...new Set(parsed.data.dates)].sort()
  const warnings: McpFinding[] = []
  const blockers: McpFinding[] = []
  const notRecorded: NotRecorded[] = []

  const [students, assignments] = await Promise.all([
    readGw.findStudentIdentities(schoolId, studentIds),
    readGw.listRosterAssignments(schoolId, studentIds, classPeriodId),
  ])
  const nameById = new Map(
    students.map(({ id, person }) => [id, `${person.name} ${person.lastname}`])
  )
  for (const id of studentIds) {
    if (!nameById.has(id))
      blockers.push({ field: 'studentIds', value: id, reason: 'unknownStudent' })
  }
  if (blockers.length > 0) return blockedPreview([], warnings, blockers)

  // Classe de chaque élève, jour par jour.
  const rosterByDay = new Map<string, Map<string, { name: string; studentIds: Set<string> }>>()
  for (const date of dates) {
    const { startsBefore, endsFrom } = attendanceRosterWindow(utcDay(date))
    const classes = new Map<string, { name: string; studentIds: Set<string> }>()
    for (const studentId of studentIds) {
      const held = assignments.filter(
        (row) =>
          row.enrollment.studentId === studentId &&
          row.startAt < startsBefore &&
          (row.endAt === null || row.endAt >= endsFrom)
      )
      if (held.length === 0) {
        const where = `${date} · ${nameById.get(studentId)}`
        notRecorded.push({ where, reason: 'studentNotInClass' })
        warnings.push({ field: 'studentIds', value: where, reason: 'studentNotInClass' })
      }
      for (const { classPeriod } of held) {
        const entry = classes.get(classPeriod.id) ?? {
          name: classPeriod.name,
          studentIds: new Set(),
        }
        entry.studentIds.add(studentId)
        classes.set(classPeriod.id, entry)
      }
    }
    rosterByDay.set(date, classes)
  }

  const classPeriodIds = [...new Set(assignments.map((row) => row.classPeriod.id))]
  const sessions =
    classPeriodIds.length === 0
      ? []
      : await readGw.listAttendanceSessionsOn(
          schoolId,
          classPeriodIds,
          dates.map(utcDay),
          studentIds
        )

  const calls: PlannedCall[] = []
  for (const date of dates) {
    for (const [classId, roster] of rosterByDay.get(date) ?? []) {
      const where = `${date} · ${roster.name}`
      const opened = sessions.filter(
        (session) => session.classPeriodId === classId && dayOf(session.occurredOn) === date
      )
      const usable = opened.filter((session) => session.status !== 'CANCELLED')
      if (usable.length === 0) {
        const reason = opened.length === 0 ? 'noCallOnDate' : 'callCancelled'
        notRecorded.push({ where, reason })
        warnings.push({ field: 'dates', value: where, reason })
        continue
      }
      for (const session of usable) {
        const changed: PlannedCall['students'] = []
        for (const studentId of roster.studentIds) {
          const name = nameById.get(studentId) ?? studentId
          const entry = session.entries.find((row) => row.studentId === studentId)
          const same =
            entry?.status === status &&
            (status !== 'LATE' || lateMinutes === null || entry.lateMinutes === lateMinutes)
          if (same) {
            warnings.push({
              field: 'status',
              value: `${where} · ${name}`,
              reason: 'alreadyRecorded',
            })
            continue
          }
          changed.push({ id: studentId, name, from: entry?.status ?? null })
        }
        if (changed.length === 0) continue
        if (session.status === 'VALIDATED') {
          warnings.push({ field: 'dates', value: where, reason: 'validatedCallCorrected' })
        }
        calls.push({
          sessionId: session.id,
          date,
          class: { id: classId, name: roster.name },
          callStatus: session.status === 'VALIDATED' ? 'VALIDATED' : 'DRAFT',
          students: changed,
        })
      }
    }
  }

  if (calls.length === 0) {
    blockers.push({ field: 'dates', value: dates.join(', '), reason: 'nothingToRecord' })
    return blockedPreview([], warnings, blockers)
  }

  const resolved = { tool: RECORD_ATTENDANCE_TOOL, status, lateMinutes, notRecorded, calls }
  return saveDraftPreview(scope, RECORD_ATTENDANCE_TOOL, resolved, [], warnings, blockers)
}
