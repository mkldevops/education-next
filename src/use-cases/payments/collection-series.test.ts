import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMock = {
  payment: { aggregate: vi.fn(), findMany: vi.fn() },
  receipt: { aggregate: vi.fn() },
  mealPayment: { findMany: vi.fn() },
  childcarePayment: { findMany: vi.fn() },
}

vi.mock('@/lib/db', () => ({ db: dbMock }))
vi.mock('@/lib/school-regional-settings', () => ({
  getSchoolRegionalSettings: vi
    .fn()
    .mockResolvedValue({ currency: 'EUR', timeZone: 'Indian/Mayotte' }),
}))

// Import dynamique obligatoire : `vi.mock` est hoisté, sa factory est lazy.
const { getCollectionSeries } = await import('./collection-series')
const { getSchoolRegionalSettings } = await import('@/lib/school-regional-settings')

const reference = new Date('2026-11-03T10:00:00.000Z')

beforeEach(() => {
  vi.clearAllMocks()
  dbMock.payment.aggregate.mockResolvedValue({
    _max: { paidAt: new Date('2026-11-02T00:00:00.000Z') },
  })
  dbMock.payment.findMany.mockResolvedValue([
    { amount: 60, paidAt: new Date('2026-11-02T00:00:00.000Z') },
  ])
  dbMock.receipt.aggregate.mockResolvedValue({ _max: { paidAt: null } })
  dbMock.mealPayment.findMany.mockResolvedValue([])
  dbMock.childcarePayment.findMany.mockResolvedValue([])
})

describe('getCollectionSeries', () => {
  it('caps the latest-payment lookup at the end of today, within the school scope', async () => {
    await getCollectionSeries(
      'school-1',
      'period-1',
      { granularity: 'day', range: '7d' },
      reference
    )

    expect(dbMock.payment.aggregate).toHaveBeenCalledWith({
      where: expect.objectContaining({
        schoolId: 'school-1',
        isActive: true,
        enrollment: expect.objectContaining({
          schoolId: 'school-1',
          classAssignments: { some: { classPeriod: { periodId: 'period-1' } } },
        }),
        paidAt: { lt: new Date('2026-11-04T00:00:00.000Z') },
      }),
      _max: { paidAt: true },
    })
  })

  it('reads only the rows of the charted window', async () => {
    const series = await getCollectionSeries(
      'school-1',
      null,
      { granularity: 'day', range: '7d' },
      reference
    )

    expect(dbMock.payment.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        paidAt: {
          gte: new Date('2026-10-27T00:00:00.000Z'),
          lt: new Date('2026-11-03T00:00:00.000Z'),
        },
      }),
      select: { amount: true, paidAt: true },
    })
    expect(series).toHaveLength(7)
    expect(series.at(-1)).toEqual({ key: '2026-11-02', amount: 60, count: 1 })
  })

  it('adds meal and childcare receipt lines on the school local day', async () => {
    dbMock.receipt.aggregate.mockResolvedValue({
      _max: { paidAt: new Date('2026-11-02T22:30:00.000Z') },
    })
    dbMock.mealPayment.findMany.mockResolvedValue([
      { amount: 15, receipt: { paidAt: new Date('2026-11-01T22:30:00.000Z') } },
    ])
    dbMock.childcarePayment.findMany.mockResolvedValue([
      { amount: 40, receipt: { paidAt: new Date('2026-11-02T08:00:00.000Z') } },
    ])

    const series = await getCollectionSeries(
      'school-1',
      null,
      { granularity: 'day', range: '7d' },
      reference
    )

    expect(dbMock.mealPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          schoolId: 'school-1',
          receipt: expect.objectContaining({ cancelledAt: null }),
        }),
      })
    )
    expect(series.at(-1)).toEqual({ key: '2026-11-03', amount: 0, count: 0 })
    expect(series.at(-2)).toEqual({ key: '2026-11-02', amount: 115, count: 3 })
  })

  it('keeps a backdated receipt on its day west of UTC', async () => {
    vi.mocked(getSchoolRegionalSettings).mockResolvedValueOnce({
      currency: 'EUR',
      timeZone: 'America/Martinique',
    } as Awaited<ReturnType<typeof getSchoolRegionalSettings>>)
    dbMock.mealPayment.findMany.mockResolvedValue([
      { amount: 15, receipt: { paidAt: new Date('2026-11-01T00:00:00.000Z') } },
    ])

    const series = await getCollectionSeries(
      'school-1',
      null,
      { granularity: 'day', range: '7d' },
      reference
    )

    expect(series.find((point) => point.key === '2026-11-01')?.amount).toBe(15)
  })
})
