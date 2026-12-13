import { beforeEach, describe, expect, it, vi } from 'vitest'

const { loadCashDay, loadUnreceiptedPayments, isCashDayTuitionEnabled } = vi.hoisted(() => ({
  loadCashDay: vi.fn(),
  loadUnreceiptedPayments: vi.fn(),
  isCashDayTuitionEnabled: vi.fn(),
}))
vi.mock('@/gateways/cash-day-gateway', () => ({ loadCashDay, loadUnreceiptedPayments }))
vi.mock('@/use-cases/config/is-cash-day-tuition-enabled', () => ({ isCashDayTuitionEnabled }))
vi.mock('@/lib/school-regional-settings', () => ({
  getSchoolRegionalSettings: vi.fn().mockResolvedValue({ currency: 'KMF', timeZone: 'UTC' }),
}))
vi.mock('@/lib/db', () => ({ db: {} }))

const { getCashDayFromMcp } = await import('./get-cash-day')

const scope = {
  schoolId: 'school-a',
  userId: 'admin-a',
  paymentsEnabled: true,
  owner: { kind: 'ADMIN_SESSION' as const, userId: 'admin-a' },
}

const totals = (total: number) => ({
  count: total ? 1 : 0,
  total,
  byMethod: total ? { CASH: total } : {},
  byLine: { CANTEEN: 0, SNACK: total, CHILDCARE: 0, TUITION: 0 },
})

beforeEach(() => {
  vi.clearAllMocks()
  isCashDayTuitionEnabled.mockResolvedValue(false)
  loadCashDay.mockResolvedValue({
    issued: totals(2500),
    cancelled: totals(0),
    net: totals(2500),
    issuedRows: [
      {
        id: 'receipt-1',
        number: 143,
        familyId: 'family-1',
        createdAt: new Date('2026-12-08T04:56:52.000Z'),
        family: 'DURAND',
        total: 2500,
        method: 'CASH',
        cancelled: false,
      },
    ],
    cancelledRows: [],
  })
  loadUnreceiptedPayments.mockResolvedValue({
    rows: [
      { id: 'payment-1', familyId: 'family-2', family: 'MARTIN', amount: 10000, method: 'CASH' },
    ],
    byMethod: [{ method: 'CASH', amount: 10000 }],
    total: 10000,
    truncated: false,
  })
})

describe('getCashDayFromMcp', () => {
  it('returns the receipts and totals of the requested school day', async () => {
    const result = await getCashDayFromMcp(scope, { day: '2026-12-08' })

    expect(loadCashDay).toHaveBeenCalledWith('school-a', '2026-12-08', 'UTC')
    expect(result).toMatchObject({
      day: '2026-12-08',
      currency: 'KMF',
      net: { total: 2500 },
      receipts: [{ number: 'R-000143', payer: 'DURAND', total: 2500, method: 'CASH' }],
      unreceiptedTuition: { includedInTotals: false, total: 10000 },
    })
  })

  it('adds counter tuition to the totals when the school cashes it at the desk', async () => {
    isCashDayTuitionEnabled.mockResolvedValue(true)

    const result = await getCashDayFromMcp(scope, { day: '2026-12-08' })

    expect(result).toMatchObject({
      issued: { total: 12500 },
      net: { total: 12500, byLine: { TUITION: 10000 } },
      unreceiptedTuition: { includedInTotals: true },
    })
  })

  it('totals the whole day of counter tuition even when the payment list is cut', async () => {
    isCashDayTuitionEnabled.mockResolvedValue(true)
    loadUnreceiptedPayments.mockResolvedValue({
      rows: [
        { id: 'payment-1', familyId: 'family-2', family: 'MARTIN', amount: 10000, method: 'CASH' },
      ],
      byMethod: [
        { method: 'CASH', amount: 30000 },
        { method: 'MOBILE_MONEY', amount: 5000 },
      ],
      total: 35000,
      truncated: true,
    })

    const result = await getCashDayFromMcp(scope, { day: '2026-12-08' })

    expect(result).toMatchObject({
      issued: { total: 37500 },
      net: { total: 37500, byLine: { TUITION: 35000 } },
      unreceiptedTuition: { total: 35000, truncated: true },
    })
  })

  it('hides tuition payments when payments are turned off', async () => {
    const result = await getCashDayFromMcp({ ...scope, paymentsEnabled: false }, {})

    expect(loadUnreceiptedPayments).not.toHaveBeenCalled()
    expect(result).toMatchObject({ unreceiptedTuition: null })
  })

  it('refuses a future day and a malformed one', async () => {
    expect(await getCashDayFromMcp(scope, { day: '2999-01-01' })).toBe('futureDay')
    expect(await getCashDayFromMcp(scope, { day: '08/12/2026' })).toBe('validationError')
    expect(loadCashDay).not.toHaveBeenCalled()
  })
})
