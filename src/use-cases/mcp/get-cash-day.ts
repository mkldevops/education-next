import { z } from 'zod'
import { addUnreceiptedTuition } from '@/domain/cash-day'
import { formatReceiptNumber } from '@/domain/receipt'
import { schoolToday } from '@/domain/school-date'
import { loadCashDay, loadUnreceiptedPayments } from '@/gateways/cash-day-gateway'
import { getSchoolRegionalSettings } from '@/lib/school-regional-settings'
import { isCashDayTuitionEnabled } from '@/use-cases/config/is-cash-day-tuition-enabled'
import type { DraftScope } from './draft-scope'

export const cashDaySchema = z.object({ day: z.iso.date().optional() })

type Row = Awaited<ReturnType<typeof loadCashDay>>['issuedRows'][number]

const toReceipt = (row: Row) => ({
  receiptId: row.id,
  number: formatReceiptNumber(row.number),
  familyId: row.familyId,
  payer: row.family,
  total: row.total,
  method: row.method,
  issuedAt: row.createdAt.toISOString(),
  cancelled: row.cancelled,
})

/**
 * Caisse d'un jour, comme l'écran « caisse du jour » : reçus émis ce jour local de l'école,
 * reçus annulés ce jour-là, et les totaux émis / annulés / net par mode et par poste. Une école
 * qui encaisse l'écolage au guichet y ajoute ses paiements sans reçu ; sinon ils sont rendus à
 * part (`unreceiptedTuition`), hors du total, quand les paiements sont ouverts.
 *
 * Le jour est celui de la saisie, pas la date de versement : un paiement antidaté au 15/10 mais
 * saisi le 21/11 tombe dans la caisse du 21/11, comme sur l'écran.
 */
export async function getCashDayFromMcp(scope: DraftScope, input: z.infer<typeof cashDaySchema>) {
  const parsed = cashDaySchema.safeParse(input)
  if (!parsed.success) return 'validationError' as const
  const { schoolId, paymentsEnabled } = scope

  const [{ currency, timeZone }, tuitionFlag] = await Promise.all([
    getSchoolRegionalSettings(schoolId),
    isCashDayTuitionEnabled(schoolId),
  ])
  const today = schoolToday(timeZone)
  const day = parsed.data.day ?? today
  if (day > today) return 'futureDay' as const

  const tuitionInCash = paymentsEnabled && tuitionFlag
  const [cash, unreceipted] = await Promise.all([
    loadCashDay(schoolId, day, timeZone),
    paymentsEnabled ? loadUnreceiptedPayments(schoolId, day, timeZone) : null,
  ])

  return {
    day,
    currency,
    issued:
      tuitionInCash && unreceipted
        ? addUnreceiptedTuition(cash.issued, unreceipted.byMethod)
        : cash.issued,
    cancelled: cash.cancelled,
    net:
      tuitionInCash && unreceipted
        ? addUnreceiptedTuition(cash.net, unreceipted.byMethod)
        : cash.net,
    receipts: cash.issuedRows.map(toReceipt),
    cancelledReceipts: cash.cancelledRows.map(toReceipt),
    unreceiptedTuition: unreceipted
      ? {
          includedInTotals: tuitionInCash,
          total: unreceipted.total,
          truncated: unreceipted.truncated,
          payments: unreceipted.rows.map((row) => ({
            familyId: row.familyId,
            payer: row.family,
            amount: row.amount,
            method: row.method,
          })),
        }
      : null,
  }
}
