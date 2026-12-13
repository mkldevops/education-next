import { summarizeCashDay } from '@/domain/cash-day'
import { groupFamilyPayments } from '@/domain/payment'
import { schoolDayBounds } from '@/domain/school-date'
import { teacherName } from '@/domain/teacher'
import { db } from '@/lib/db'
import { roundHalfUp } from '@/lib/decimal'

const receiptSelect = {
  id: true,
  number: true,
  total: true,
  method: true,
  createdAt: true,
  cancelledAt: true,
  familyId: true,
  family: { select: { name: true } },
  teacher: { select: { firstName: true, lastName: true } },
  mealPayments: { select: { amount: true, account: { select: { service: true } } } },
  childcarePayments: { select: { amount: true } },
} as const

const UNRECEIPTED_LIMIT = 200

/** Reçus émis et reçus annulés pendant le jour local `day` de l'école, et leur caisse. */
export async function loadCashDay(schoolId: string, day: string, timeZone: string) {
  const { start, end } = schoolDayBounds(day, timeZone)
  const [issued, cancelled] = await Promise.all([
    db.receipt.findMany({
      where: { schoolId, createdAt: { gte: start, lt: end } },
      select: receiptSelect,
      orderBy: { number: 'asc' },
    }),
    db.receipt.findMany({
      where: { schoolId, cancelledAt: { gte: start, lt: end } },
      select: receiptSelect,
      orderBy: { number: 'asc' },
    }),
  ])
  const toCash = (receipt: (typeof issued)[number]) => ({
    total: Number(receipt.total),
    method: receipt.method,
    meals: receipt.mealPayments.map((payment) => ({
      service: payment.account.service,
      amount: Number(payment.amount),
    })),
    childcare: receipt.childcarePayments.map((payment) => ({ amount: Number(payment.amount) })),
  })
  const toRow = (receipt: (typeof issued)[number]) => ({
    id: receipt.id,
    number: receipt.number,
    familyId: receipt.familyId,
    createdAt: receipt.createdAt,
    family: receipt.family?.name ?? (receipt.teacher ? teacherName(receipt.teacher) : ''),
    total: Number(receipt.total),
    method: receipt.method,
    cancelled: receipt.cancelledAt !== null,
  })

  return {
    ...summarizeCashDay({ issued: issued.map(toCash), cancelled: cancelled.map(toCash) }),
    issuedRows: issued.map(toRow),
    cancelledRows: cancelled.map(toRow),
  }
}

/**
 * Paiements d'écolage enregistrés pendant le jour local `day` sans reçu, remboursements compris,
 * une ligne par somme versée. Ils restent hors de la caisse, que seuls les reçus font : un
 * paiement qui reçoit son reçu plus tard quitte cette liste et compte le jour du reçu. Les
 * paiements annulés sont inactifs, donc absents. Une ligne à zéro n'est pas un encaissement : le
 * paiement en ligne en écrit une par inscription déjà soldée, sans reçu. La lecture est bornée à
 * `limit` lignes ; `truncated` dit que le jour en compte davantage. `byMethod` et `total` couvrent
 * tout le jour, au-delà de cette borne : c'est eux qui alimentent les totaux de caisse.
 */
export async function loadUnreceiptedPayments(
  schoolId: string,
  day: string,
  timeZone: string,
  limit = UNRECEIPTED_LIMIT
) {
  const { start, end } = schoolDayBounds(day, timeZone)
  const where = {
    schoolId,
    isActive: true,
    receiptId: null,
    amount: { not: 0 },
    createdAt: { gte: start, lt: end },
  }
  const [payments, sums] = await Promise.all([
    db.payment.findMany({
      where,
      select: {
        id: true,
        familyId: true,
        enrollmentId: true,
        amount: true,
        method: true,
        reference: true,
        paidAt: true,
        cashedAt: true,
        paymentTransactionId: true,
        createdAt: true,
        family: { select: { name: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit + 1,
    }),
    db.payment.groupBy({ by: ['method'], where, _sum: { amount: true } }),
  ])
  const byMethod = sums.map((sum) => ({
    method: sum.method as string,
    amount: roundHalfUp(Number(sum._sum.amount ?? 0)),
  }))
  const rows = groupFamilyPayments(payments.slice(0, limit))
    .sort((a, b) => a.lines[0].createdAt.getTime() - b.lines[0].createdAt.getTime())
    .map((payment) => ({
      id: payment.id,
      familyId: payment.familyId,
      family: payment.lines[0].family.name,
      amount: payment.amount,
      method: payment.method,
    }))

  return {
    rows,
    byMethod,
    total: roundHalfUp(byMethod.reduce((sum, entry) => sum + entry.amount, 0)),
    truncated: payments.length > limit,
  }
}
