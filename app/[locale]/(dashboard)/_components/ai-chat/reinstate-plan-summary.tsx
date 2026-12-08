'use client'

import { CircleAlert } from 'lucide-react'
import { useFormatter, useLocale, useTranslations } from 'next-intl'
import type { ReactNode } from 'react'
import { z } from 'zod'
import { DEFAULT_CURRENCY, formatCurrency } from '@/lib/decimal'
import { UNPRICED_PLAN_NAME } from '@/lib/payment-config'
import type { DraftPlan } from './draft-plans'
import { dayFromIso, SummaryRows } from './summary-rows'

const reinstateSchema = z.object({
  currency: z.string().optional(),
  students: z.array(
    z.object({
      name: z.string(),
      leftAt: z.string().nullable(),
      mode: z.enum(['undoDeparture', 'reinstateOnly']),
      notResumed: z.array(z.enum(['meals', 'childcare'])),
      nextStep: z.string().nullable(),
      enrollments: z.array(
        z.object({
          plan: z.object({ name: z.string() }),
          class: z.object({ name: z.string() }),
          period: z.object({ name: z.string() }),
          pricing: z
            .object({
              paid: z.number(),
              before: z.object({
                totalAmount: z.number(),
                remaining: z.number(),
                writeOffAmount: z.number().nullable(),
              }),
              after: z.object({ totalAmount: z.number(), remaining: z.number() }),
            })
            .optional(),
        })
      ),
    })
  ),
})

type ReinstatePlan = z.infer<typeof reinstateSchema>

function ReinstateSummary({ plan }: { plan: ReinstatePlan }) {
  const t = useTranslations('dashboard.assistant.tools.summary')
  const locale = useLocale()
  const format = useFormatter()
  const tEnrollments = useTranslations('dashboard.pages.enrollments')
  // L'aperçu ne porte la devise que si les paiements sont actifs : sinon, aucune formule ne se nomme.
  const paymentsEnabled = plan.currency !== undefined
  const money = (amount: number) =>
    formatCurrency(amount, locale, plan.currency ?? DEFAULT_CURRENCY)
  const planLabel = (name: string) => {
    if (!paymentsEnabled) return []
    return [name === UNPRICED_PLAN_NAME ? tEnrollments('unpriced.badge') : name]
  }
  const change = (from: number, to: number) =>
    from === to ? money(to) : `${money(from)} → ${money(to)}`

  return (
    <>
      {plan.students.map((student) => (
        <section key={student.name} className="space-y-1">
          <p className="font-medium text-sm">{student.name}</p>
          {student.leftAt && student.mode === 'undoDeparture' ? (
            <p className="text-sm">
              {t('departureUndone', {
                date: format.dateTime(dayFromIso(student.leftAt), {
                  dateStyle: 'short',
                  timeZone: 'UTC',
                }),
              })}
            </p>
          ) : null}
          {student.mode === 'reinstateOnly' ? (
            <p className="text-sm">{student.nextStep ? t('reinstateOnly') : t('stillEnrolled')}</p>
          ) : null}
          {student.enrollments.map((enrollment) => {
            const rows: Array<[string, string]> = [
              [
                t('class'),
                [
                  enrollment.class.name,
                  ...planLabel(enrollment.plan.name),
                  enrollment.period.name,
                ].join(' · '),
              ],
            ]
            const { pricing } = enrollment
            if (pricing) {
              rows.push(
                [t('total'), change(pricing.before.totalAmount, pricing.after.totalAmount)],
                [t('paid'), money(pricing.paid)],
                [t('remaining'), change(pricing.before.remaining, pricing.after.remaining)]
              )
            }
            return (
              <div key={`${enrollment.class.name}|${enrollment.period.name}`} className="space-y-1">
                <SummaryRows rows={rows} />
                {pricing?.before.writeOffAmount ? (
                  <p className="text-sm">
                    {t('writeOffRestored', { amount: money(pricing.before.writeOffAmount) })}
                  </p>
                ) : null}
              </div>
            )
          })}
          {student.notResumed.length > 0 ? (
            <p className="flex items-start gap-2 rounded border border-warning bg-surface p-2 text-sm">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
              {t('notResumed', { items: student.notResumed.map((item) => t(item)).join(', ') })}
            </p>
          ) : null}
        </section>
      ))}
    </>
  )
}

/** Résumé lisible d'un aperçu de réintégration ; `null` si le plan n'a pas la forme attendue. */
export function reinstatePlanSummary(plan: DraftPlan): ReactNode | null {
  if (plan.tool !== 'reinstate_student') return null
  const parsed = reinstateSchema.safeParse(plan)
  return parsed.success ? <ReinstateSummary plan={parsed.data} /> : null
}
