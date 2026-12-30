import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const createForFamily = vi.fn()
const lockFamilyForPayment = vi.fn()
const readLockedFamilyBalances = vi.fn()

vi.mock('@/gateways/payment-gateway', () => ({
  paymentGateway: {
    createForFamily: (...args: unknown[]) => createForFamily(...args),
    lockFamilyForPayment: (...args: unknown[]) => lockFamilyForPayment(...args),
  },
}))
vi.mock('@/use-cases/payments/locked-family-balance', () => ({
  readLockedFamilyBalances: (...args: unknown[]) => readLockedFamilyBalances(...args),
}))
vi.mock('@/lib/school-regional-settings', () => ({
  getSchoolRegionalSettings: async () => ({ currency: 'EUR', timeZone: 'UTC' }),
}))

const { recordReceipt } = await import('./record-receipt')

type ReceiptGw = Parameters<typeof recordReceipt>[1]
type AccountGw = Parameters<typeof recordReceipt>[2]
type ConfigGw = Parameters<typeof recordReceipt>[3]
type ChildcareGw = Parameters<typeof recordReceipt>[4]

const schoolId = 'school-a'
const familyId = '0b6e3c1a-2d4f-4a5b-9c8d-7e6f5a4b3c2d'
const studentId = '7f9c2b6e-1d3a-4c5b-8e9f-0a1b2c3d4e5f'
const idempotencyKey = '5d1c9a2e-8b7f-4e3d-a6c5-b4a39281706f'
const chargeId = '2a7d6f10-4c3b-4e8a-9b1c-6d5e4f3a2b1c'
const tx = { tx: true }

// Lundi, mardi, jeudi, vendredi depuis le lundi 7 septembre.
const segment = {
  id: 's',
  accountId: 'account-1',
  periodId: 'p',
  weekdays: [1, 2, 4, 5],
  startOn: '2026-09-07',
  endOn: null,
  periodEnd: '2027-07-03',
}

function setup(flags: Record<string, string> = {}) {
  const receiptGw = {
    transaction: vi.fn(async (fn: (client: unknown) => unknown) => fn(tx)),
    findByIdempotencyKey: vi.fn().mockResolvedValue(null),
    findStudentFamilies: vi
      .fn()
      .mockResolvedValue([
        { id: studentId, person: { families: [{ familyId, relationType: 'PARENT' }] } },
      ]),
    findChargedStudentFamilies: vi
      .fn()
      .mockResolvedValue([
        { id: studentId, person: { families: [{ familyId, relationType: 'PARENT' }] } },
      ]),
    nextNumber: vi.fn().mockResolvedValue(7),
    create: vi.fn().mockResolvedValue({ id: 'receipt-1' }),
    createMealPayments: vi.fn(),
  }
  const accountGw = {
    lockAccounts: vi.fn().mockResolvedValue([{ id: 'account-1', studentId, service: 'CANTEEN' }]),
    listSegments: vi.fn().mockResolvedValue([segment]),
    listLedgers: vi.fn().mockResolvedValue({ adjustments: [], payments: [] }),
    listAbsences: vi.fn().mockResolvedValue([]),
    listPrices: vi
      .fn()
      .mockResolvedValue([{ service: 'CANTEEN', amount: 500, effectiveFrom: '2026-09-01' }]),
    findClosures: vi.fn().mockResolvedValue([]),
  }
  const configGw = {
    get: vi.fn(async (_school: string, key: string) => ({ value: flags[key] ?? 'true' })),
  }
  const childcareGw = {
    lockCharges: vi
      .fn()
      .mockResolvedValue([{ id: chargeId, studentId, cancelled: false, remaining: 6000, paid: 0 }]),
    createPayments: vi.fn(),
  }
  const run = (input: Partial<Parameters<typeof recordReceipt>[0]> = {}) =>
    recordReceipt(
      {
        schoolId,
        recordedById: 'admin-1',
        idempotencyKey,
        familyId,
        method: 'CASH',
        tuition: 0,
        meals: [{ studentId, service: 'CANTEEN', amount: 1000, expectedPaidThrough: null }],
        ...input,
      },
      receiptGw as unknown as ReceiptGw,
      accountGw as unknown as AccountGw,
      configGw as unknown as ConfigGw,
      childcareGw as unknown as ChildcareGw
    )
  return { receiptGw, accountGw, childcareGw, run }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-14T08:00:00.000Z'))
  lockFamilyForPayment.mockResolvedValue(true)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('recordReceipt childcare lines', () => {
  const line = { chargeId, amount: 6000 }

  it('labels the month on the receipt without any canteen line', async () => {
    const { receiptGw, accountGw, childcareGw, run } = setup()

    expect(await run({ meals: [], childcare: [line] })).toEqual({ id: 'receipt-1' })
    expect(accountGw.lockAccounts).toHaveBeenCalledWith(tx, schoolId, [])
    expect(receiptGw.create).toHaveBeenCalledWith(
      tx,
      schoolId,
      expect.objectContaining({ total: 6000 })
    )
    expect(childcareGw.createPayments).toHaveBeenCalledWith(tx, schoolId, 'receipt-1', [line])
  })

  it('accepts a partial payment', async () => {
    const { childcareGw, run } = setup()

    await run({ meals: [], childcare: [{ chargeId, amount: 2500 }] })

    expect(childcareGw.createPayments).toHaveBeenCalledOnce()
  })

  it('refuses more than what is left on the month', async () => {
    const { receiptGw, childcareGw, run } = setup()
    childcareGw.lockCharges.mockResolvedValue([
      { id: chargeId, studentId, cancelled: false, remaining: 1000, paid: 5000 },
    ])

    expect(await run({ meals: [], childcare: [line] })).toBe('childcareOverpayment')
    expect(receiptGw.create).not.toHaveBeenCalled()
  })

  it('refuses a month cancelled or unknown in this school', async () => {
    const { receiptGw, childcareGw, run } = setup()
    childcareGw.lockCharges.mockResolvedValue([])
    expect(await run({ meals: [], childcare: [line] })).toBe('staleState')

    childcareGw.lockCharges.mockResolvedValue([
      { id: chargeId, studentId, cancelled: true, remaining: 6000, paid: 0 },
    ])
    expect(await run({ meals: [], childcare: [line] })).toBe('staleState')
    expect(receiptGw.create).not.toHaveBeenCalled()
  })

  it('refuses a child whose debtor family is another one', async () => {
    const { receiptGw, run } = setup()
    receiptGw.findChargedStudentFamilies.mockResolvedValue([
      { id: studentId, person: { families: [{ familyId: 'other', relationType: 'PARENT' }] } },
    ])

    expect(await run({ meals: [], childcare: [line] })).toBe('notInFamily')
    expect(receiptGw.create).not.toHaveBeenCalled()
  })

  it('resolves childcare families from the validated charges, not the meals lookup', async () => {
    const { receiptGw, run } = setup()

    await run({ meals: [], childcare: [line] })

    expect(receiptGw.findChargedStudentFamilies).toHaveBeenCalledWith(tx, schoolId, [chargeId])
    expect(receiptGw.findStudentFamilies).toHaveBeenCalledWith(tx, schoolId, [])
  })

  it('returns the issued receipt on a replay', async () => {
    const { receiptGw, childcareGw, run } = setup()
    await run({ meals: [], childcare: [line] })
    const requestHash = receiptGw.create.mock.calls[0]?.[2].requestHash
    receiptGw.findByIdempotencyKey.mockResolvedValue({ id: 'receipt-1', requestHash })

    expect(await run({ meals: [], childcare: [line] })).toEqual({ id: 'receipt-1' })
    expect(childcareGw.createPayments).toHaveBeenCalledOnce()
  })

  it('leaves receipts without childcare untouched', async () => {
    const { childcareGw, run } = setup()

    await run()

    expect(childcareGw.lockCharges).not.toHaveBeenCalled()
    expect(childcareGw.createPayments).not.toHaveBeenCalled()
  })
})

describe('recordReceipt', () => {
  it('buys served days at the price of the day and numbers the receipt', async () => {
    const { receiptGw, run } = setup()

    expect(await run()).toEqual({ id: 'receipt-1' })
    expect(receiptGw.create).toHaveBeenCalledWith(
      tx,
      schoolId,
      expect.objectContaining({ familyId, number: 7, total: 1000, method: 'CASH' })
    )
    expect(receiptGw.createMealPayments).toHaveBeenCalledWith(tx, schoolId, 'receipt-1', [
      {
        accountId: 'account-1',
        amount: 1000,
        unitPrice: 500,
        daysAdded: 2,
        paidThroughAtReceipt: '2026-09-08',
        creditAtReceipt: 0,
      },
    ])
    expect(createForFamily).toHaveBeenCalledWith(tx, schoolId, [])
  })

  it('returns the receipt already issued for the same request', async () => {
    const first = setup()
    await first.run()
    const requestHash = first.receiptGw.create.mock.calls[0][2].requestHash

    const { receiptGw, run } = setup()
    receiptGw.findByIdempotencyKey.mockResolvedValue({ id: 'receipt-0', requestHash })

    expect(await run()).toEqual({ id: 'receipt-0' })
    expect(receiptGw.transaction).not.toHaveBeenCalled()
  })

  it('refuses the same key with another content', async () => {
    const { receiptGw, run } = setup()
    receiptGw.findByIdempotencyKey.mockResolvedValue({ id: 'receipt-0', requestHash: 'other' })

    expect(await run()).toBe('idempotencyConflict')
    expect(receiptGw.transaction).not.toHaveBeenCalled()
  })

  it('resolves a concurrent insert of the same key by replaying it', async () => {
    const { receiptGw, run } = setup()
    receiptGw.transaction.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    receiptGw.findByIdempotencyKey
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'receipt-0', requestHash: 'other' })

    expect(await run()).toBe('idempotencyConflict')
  })

  it('refuses when another payment moved "paid through" since the preview', async () => {
    const { receiptGw, accountGw, run } = setup()
    accountGw.listLedgers.mockResolvedValue({
      adjustments: [{ accountId: 'account-1', kind: 'OPENING', days: 1, reason: 'Cahier' }],
      payments: [],
    })

    expect(await run()).toBe('staleState')
    expect(receiptGw.create).not.toHaveBeenCalled()
  })

  it('refuses a service without a price on the day', async () => {
    const { accountGw, run } = setup()
    accountGw.listPrices.mockResolvedValue([])

    expect(await run()).toBe('noPrice')
  })

  it('refuses a student without the service', async () => {
    const { accountGw, run } = setup()
    accountGw.lockAccounts.mockResolvedValue([])

    expect(await run()).toBe('notSubscribed')
  })

  it('refuses a student whose debt belongs to another family', async () => {
    const { receiptGw, run } = setup()
    receiptGw.findStudentFamilies.mockResolvedValue([
      { id: studentId, person: { families: [{ familyId: 'other', relationType: 'PARENT' }] } },
    ])

    expect(await run()).toBe('notInFamily')
  })

  it('refuses an archived or unknown family', async () => {
    const { run } = setup()
    lockFamilyForPayment.mockResolvedValue(false)

    expect(await run()).toBe('notFound')
  })

  it('spreads tuition over the family enrollments, tied to the receipt', async () => {
    const { receiptGw, run } = setup()
    readLockedFamilyBalances.mockResolvedValue([
      { enrollmentId: 'enrollment-1', remainingBalance: 300, totalAmount: 300, discount: 0 },
    ])

    expect(await run({ tuition: 200, meals: [] })).toEqual({ id: 'receipt-1' })
    expect(receiptGw.create).toHaveBeenCalledWith(
      tx,
      schoolId,
      expect.objectContaining({ total: 200 })
    )
    expect(createForFamily).toHaveBeenCalledWith(tx, schoolId, [
      expect.objectContaining({
        familyId,
        enrollmentId: 'enrollment-1',
        amount: 200,
        method: 'CASH',
        receiptId: 'receipt-1',
      }),
    ])
  })

  it('refuses tuition above what the family owes', async () => {
    const { receiptGw, run } = setup()
    readLockedFamilyBalances.mockResolvedValue([
      { enrollmentId: 'enrollment-1', remainingBalance: 100, totalAmount: 100, discount: 0 },
    ])

    expect(await run({ tuition: 200, meals: [] })).toBe('overpayment')
    expect(receiptGw.create).not.toHaveBeenCalled()
  })

  describe('tuition for one child (#551)', () => {
    const zaynab = '3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
    const balances = [
      { enrollmentId: zaynab, remainingBalance: 32_000, totalAmount: 64_000, discount: 0 },
      { enrollmentId: 'enrollment-2', remainingBalance: 68_000, totalAmount: 68_000, discount: 0 },
    ]

    it('puts the tuition on the chosen enrollment only', async () => {
      const { run } = setup()
      readLockedFamilyBalances.mockResolvedValue(balances)

      expect(await run({ tuition: 32_000, tuitionEnrollmentId: zaynab, meals: [] })).toEqual({
        id: 'receipt-1',
      })
      expect(createForFamily).toHaveBeenCalledWith(tx, schoolId, [
        expect.objectContaining({ enrollmentId: zaynab, amount: 32_000, receiptId: 'receipt-1' }),
      ])
    })

    it('refuses an enrollment the family cannot pay', async () => {
      const { receiptGw, run } = setup()
      readLockedFamilyBalances.mockResolvedValue(balances)

      expect(
        await run({
          tuition: 1_000,
          tuitionEnrollmentId: '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a',
          meals: [],
        })
      ).toBe('enrollmentNotPayable')
      expect(receiptGw.create).not.toHaveBeenCalled()
    })

    it('refuses more than the chosen enrollment owes', async () => {
      const { receiptGw, run } = setup()
      readLockedFamilyBalances.mockResolvedValue(balances)

      expect(await run({ tuition: 32_001, tuitionEnrollmentId: zaynab, meals: [] })).toBe(
        'overpayment'
      )
      expect(receiptGw.create).not.toHaveBeenCalled()
    })

    it('refuses a target without tuition', async () => {
      const { run } = setup()

      expect(await run({ tuition: 0, tuitionEnrollmentId: zaynab })).toBe('validationError')
    })
  })

  describe('backdated receipt', () => {
    const prices = [
      { service: 'CANTEEN', amount: 250, effectiveFrom: '2026-09-07' },
      { service: 'CANTEEN', amount: 500, effectiveFrom: '2026-09-12' },
    ]
    const paidAt = '2026-09-10'
    const storedAt = new Date('2026-09-10T00:00:00.000Z')

    it('applies the price of the payment day and dates every line on it', async () => {
      const { receiptGw, accountGw, run } = setup()
      accountGw.listPrices.mockResolvedValue(prices)
      readLockedFamilyBalances.mockResolvedValue([
        { enrollmentId: 'enrollment-1', remainingBalance: 300, totalAmount: 300, discount: 0 },
      ])

      expect(await run({ paidAt, tuition: 200 })).toEqual({ id: 'receipt-1' })
      expect(receiptGw.create).toHaveBeenCalledWith(
        tx,
        schoolId,
        expect.objectContaining({ number: 7, paidAt: storedAt })
      )
      expect(receiptGw.createMealPayments).toHaveBeenCalledWith(tx, schoolId, 'receipt-1', [
        expect.objectContaining({ unitPrice: 250, daysAdded: 4 }),
      ])
      expect(createForFamily).toHaveBeenCalledWith(tx, schoolId, [
        expect.objectContaining({ amount: 200, paidAt: storedAt }),
      ])
    })

    it.each([undefined, '2026-09-14'])('keeps the time and price of today for %s', async (day) => {
      const { receiptGw, accountGw, run } = setup()
      accountGw.listPrices.mockResolvedValue(prices)

      await run({ paidAt: day })

      expect(receiptGw.create.mock.calls[0]?.[2].paidAt).toEqual(new Date())
      expect(receiptGw.createMealPayments.mock.calls[0]?.[3][0].unitPrice).toBe(500)
    })

    it('refuses a day after today', async () => {
      const { receiptGw, run } = setup()

      expect(await run({ paidAt: '2026-09-15' })).toBe('futureDay')
      expect(receiptGw.transaction).not.toHaveBeenCalled()
    })

    it('refuses a day before the first price', async () => {
      const { receiptGw, accountGw, run } = setup()
      accountGw.listPrices.mockResolvedValue(prices)

      expect(await run({ paidAt: '2026-09-04' })).toBe('noPrice')
      expect(receiptGw.create).not.toHaveBeenCalled()
    })

    it('still refuses a coverage that moved', async () => {
      const { accountGw, run } = setup()
      accountGw.listLedgers.mockResolvedValue({
        adjustments: [],
        payments: [{ accountId: 'account-1', amount: 500, unitPrice: 500 }],
      })

      expect(await run({ paidAt })).toBe('staleState')
    })

    it('replays the same day and refuses another one under the same key', async () => {
      const { receiptGw, run } = setup()
      await run({ paidAt })
      const requestHash = receiptGw.create.mock.calls[0]?.[2].requestHash
      receiptGw.findByIdempotencyKey.mockResolvedValue({ id: 'receipt-1', requestHash })

      expect(await run({ paidAt })).toEqual({ id: 'receipt-1' })
      expect(await run({ paidAt: '2026-09-11' })).toBe('idempotencyConflict')
      expect(receiptGw.create).toHaveBeenCalledOnce()
    })
  })

  it('refuses tuition when online and manual payments are off', async () => {
    const { run } = setup({ payments_enabled: 'false' })

    expect(await run({ tuition: 200 })).toBe('paymentsDisabled')
  })

  it('refuses an empty receipt', async () => {
    const { run } = setup()

    expect(await run({ meals: [] })).toBe('validationError')
  })
})
