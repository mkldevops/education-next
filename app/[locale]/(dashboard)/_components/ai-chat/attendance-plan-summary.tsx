'use client'

import { CircleAlert } from 'lucide-react'
import { useFormatter, useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import { z } from 'zod'
import type { DraftPlan } from './draft-plans'
import { dayFromIso, SummaryRows } from './summary-rows'

const statusSchema = z.enum(['NOT_RECORDED', 'PRESENT', 'ABSENT', 'LATE'])

const attendanceSchema = z.object({
  status: statusSchema,
  lateMinutes: z.number().nullable().default(null),
  notRecorded: z.array(
    z.object({
      where: z.string(),
      reason: z.enum(['studentNotInClass', 'noCallOnDate', 'callCancelled']),
    })
  ),
  calls: z.array(
    z.object({
      sessionId: z.string(),
      date: z.string(),
      class: z.object({ name: z.string() }),
      callStatus: z.enum(['DRAFT', 'VALIDATED']),
      students: z.array(
        z.object({ id: z.string(), name: z.string(), from: statusSchema.nullable() })
      ),
    })
  ),
})

type AttendancePlan = z.infer<typeof attendanceSchema>

const DATED_WHERE = /^(\d{4}-\d{2}-\d{2}) · (.*)$/

function AttendanceSummary({ plan }: { plan: AttendancePlan }) {
  const t = useTranslations('dashboard.assistant.tools.summary')
  const tStatus = useTranslations('dashboard.pages.attendance.period.status')
  const format = useFormatter()
  const day = (value: string) =>
    format.dateTime(dayFromIso(value), { dateStyle: 'short', timeZone: 'UTC' })
  const where = (value: string) => {
    const match = DATED_WHERE.exec(value)
    return match ? `${day(match[1])} · ${match[2]}` : value
  }
  const status =
    plan.status === 'LATE' && plan.lateMinutes !== null
      ? t('lateBy', { status: tStatus('LATE'), minutes: plan.lateMinutes })
      : tStatus(plan.status)

  return (
    <>
      <SummaryRows rows={[[t('attendanceStatus'), status]]} />
      {plan.calls.map((call) => (
        <section key={call.sessionId} className="space-y-1">
          <p className="font-medium text-sm">
            {[day(call.date), call.class.name].join(' · ')}
            {call.callStatus === 'VALIDATED' ? (
              <span className="font-normal text-muted-foreground"> · {t('validatedCall')}</span>
            ) : null}
          </p>
          <ul className="space-y-0.5 text-sm">
            {call.students.map((student) => (
              <li key={student.id}>
                {student.name} :{' '}
                {student.from === null
                  ? `${status} (${t('addedToCall')})`
                  : `${tStatus(student.from)} → ${status}`}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {plan.notRecorded.length > 0 ? (
        <div className="flex items-start gap-2 rounded border border-warning bg-surface p-2 text-sm">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
          <div>
            <p className="font-medium">{t('notRecorded')}</p>
            <ul>
              {plan.notRecorded.map((skipped) => (
                <li key={`${skipped.where}|${skipped.reason}`}>
                  {where(skipped.where)} : {t(`notRecordedReason.${skipped.reason}`)}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </>
  )
}

/** Résumé lisible d'un aperçu de présences ; `null` si le plan n'a pas la forme attendue. */
export function attendancePlanSummary(plan: DraftPlan): ReactNode | null {
  if (plan.tool !== 'record_attendance') return null
  const parsed = attendanceSchema.safeParse(plan)
  return parsed.success ? <AttendanceSummary plan={parsed.data} /> : null
}
