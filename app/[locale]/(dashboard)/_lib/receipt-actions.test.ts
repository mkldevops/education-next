import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('./auth-helper', () => ({
  requireSchoolAdmin: vi.fn(),
  requireSchoolCashier: vi.fn(),
  requireSchoolReceipts: vi.fn(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('@/use-cases/receipts/record-receipt', () => ({ recordReceipt: vi.fn() }))
vi.mock('@/use-cases/receipts/cancel-receipt', () => ({ cancelReceipt: vi.fn() }))
vi.mock('@/use-cases/receipts/share-receipt', () => ({}))
vi.mock('../../(print)/_lib/receipt-view', () => ({}))
vi.mock('./invitation-email', () => ({}))
vi.mock('./receipt-email', () => ({}))
const { requireSchoolCashier } = await import('./auth-helper')
const { recordReceipt } = await import('@/use-cases/receipts/record-receipt')
const { recordReceiptAction } = await import('./receipt-actions')

const payload = {
  familyId: 'family-a',
  idempotencyKey: '7d0f6f0e-3c1c-4d0b-9a55-0f6a3f1c2b11',
  method: 'CASH' as const,
  tuition: 0,
  meals: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(requireSchoolCashier).mockResolvedValue({
    schoolId: 'school-a',
    userId: 'cashier',
  } as Awaited<ReturnType<typeof requireSchoolCashier>>)
  vi.mocked(recordReceipt).mockResolvedValue('staleState')
})

it('drops a paidAt, school or author slipped into the cashier request', async () => {
  const forged = {
    ...payload,
    paidAt: '2026-01-05',
    schoolId: 'school-b',
    recordedById: 'someone-else',
  }
  expect(await recordReceiptAction(forged)).toBe('staleState')
  expect(recordReceipt).toHaveBeenCalledWith({
    ...payload,
    paidAt: undefined,
    schoolId: 'school-a',
    recordedById: 'cashier',
  })
  expect(vi.mocked(recordReceipt).mock.calls[0]?.[0].paidAt).toBeUndefined()
})

it('records nothing without cashier authorization', async () => {
  vi.mocked(requireSchoolCashier).mockRejectedValueOnce(new Error('forbidden'))
  await expect(recordReceiptAction(payload)).rejects.toThrow('forbidden')
  expect(recordReceipt).not.toHaveBeenCalled()
})
