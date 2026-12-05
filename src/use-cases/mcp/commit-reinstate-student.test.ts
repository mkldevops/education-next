import { beforeEach, describe, expect, it, vi } from 'vitest'

const claim = vi.fn()
const findById = vi.fn()
const reclaim = vi.fn()
const release = vi.fn()
const transaction = vi.fn()
const undoDeparture = vi.fn()
const syncRosters = vi.fn()

const tx = { mcpDraft: { updateMany: vi.fn() } }

vi.mock('@/gateways/mcp-draft-gateway', () => ({
  mcpDraftGateway: { claim, findById, reclaim, release },
}))
vi.mock('@/lib/db', () => ({ db: { $transaction: transaction }, dbArchived: {} }))

const { commitReinstateStudent } = await import('./commit-reinstate-student')

const scope = {
  schoolId: 'school-1',
  userId: 'user-1',
  paymentsEnabled: true,
  owner: { kind: 'ADMIN_SESSION' as const, userId: 'user-1' },
}

const resolved = {
  tool: 'reinstate_student',
  currency: 'EUR',
  students: [
    {
      id: 'student-2',
      name: 'Mouhammad KARIM',
      leftAt: null,
      mode: 'reinstateOnly',
      enrollments: [],
      nextStep: 'preview_enroll_family',
    },
    {
      id: 'student-1',
      name: 'Nahla KARIM',
      leftAt: '2026-11-10T09:00:00.000Z',
      mode: 'undoDeparture',
      enrollments: [
        {
          id: 'enrollment-1',
          plan: { id: 'plan-1', name: 'Annuel' },
          class: { id: 'class-1', name: 'CP A' },
          period: { id: 'period-1', name: '2026-2027' },
          endMonth: '2026-11',
          pricing: {
            discount: 100,
            paid: 200,
            before: { totalAmount: 300, remaining: 100, writeOffAmount: null },
            after: { totalAmount: 900, remaining: 700 },
          },
        },
      ],
      nextStep: null,
    },
  ],
}

const input = { draftId: '33333333-3333-4333-8333-333333333333', checksum: 'abcdef012345' }
const deps = { undoDeparture, syncRosters }

function reopened(overrides: Record<string, unknown> = {}) {
  return {
    id: 'enrollment-1',
    classPeriodId: 'class-1',
    previousTotalAmount: 300,
    totalAmount: 900,
    paid: 200,
    ...overrides,
  }
}

function storedDraft(plan: unknown = resolved, extra: Record<string, unknown> = {}) {
  return {
    ownerKind: 'ADMIN_SESSION',
    keyId: null,
    userId: 'user-1',
    tool: 'reinstate_student',
    checksum: input.checksum,
    resolved: plan,
    ...extra,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  claim.mockResolvedValue({ count: 1 })
  findById.mockResolvedValue(storedDraft())
  transaction.mockImplementation((run: (client: typeof tx) => unknown) => run(tx))
  tx.mcpDraft.updateMany.mockResolvedValue({ count: 1 })
  undoDeparture.mockImplementation((_tx: unknown, { enrollmentIds }: { enrollmentIds: string[] }) =>
    Promise.resolve({ enrollments: enrollmentIds.length > 0 ? [reopened()] : [] })
  )
  syncRosters.mockResolvedValue(1)
})

describe('commitReinstateStudent', () => {
  it('reinstates each student in the scope school, in a stable order', async () => {
    const result = await commitReinstateStudent(scope, input, deps)

    expect(undoDeparture.mock.calls.map(([, call]) => call)).toEqual([
      { schoolId: 'school-1', studentId: 'student-1', enrollmentIds: ['enrollment-1'] },
      { schoolId: 'school-1', studentId: 'student-2', enrollmentIds: [] },
    ])
    expect(undoDeparture.mock.calls[0][0]).toBe(tx)
    expect(result).toEqual({
      students: [
        {
          id: 'student-1',
          name: 'Nahla KARIM',
          mode: 'undoDeparture',
          enrollments: [
            {
              id: 'enrollment-1',
              class: { id: 'class-1', name: 'CP A' },
              totalAmount: 900,
              remaining: 700,
            },
          ],
          nextStep: null,
        },
        {
          id: 'student-2',
          name: 'Mouhammad KARIM',
          mode: 'reinstateOnly',
          enrollments: [],
          nextStep: 'preview_enroll_family',
        },
      ],
    })
    expect(tx.mcpDraft.updateMany).toHaveBeenCalledWith({
      where: { id: input.draftId, schoolId: 'school-1' },
      data: { result },
    })
  })

  it('puts the reopened enrollments back on the open calls, signed by the caller', async () => {
    await commitReinstateStudent(scope, input, deps)

    expect(syncRosters).toHaveBeenCalledWith({
      schoolId: 'school-1',
      actorId: 'user-1',
      enrollmentIds: ['enrollment-1'],
    })
  })

  it('leaves the amounts out of the result when payments are off', async () => {
    const result = await commitReinstateStudent({ ...scope, paymentsEnabled: false }, input, deps)

    expect(JSON.stringify(result)).not.toMatch(/totalAmount|remaining/)
  })

  it('refuses a total that no longer matches the validated preview', async () => {
    undoDeparture.mockImplementation(
      (_tx: unknown, { enrollmentIds }: { enrollmentIds: string[] }) =>
        Promise.resolve({
          enrollments: enrollmentIds.length > 0 ? [reopened({ totalAmount: 950 })] : [],
        })
    )

    expect(await commitReinstateStudent(scope, input, deps)).toBe('staleDraft')
    expect(tx.mcpDraft.updateMany).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledWith('school-1', input.draftId)
    expect(syncRosters).not.toHaveBeenCalled()
  })

  it('refuses an enrollment cut differently since the preview', async () => {
    undoDeparture.mockImplementation(
      (_tx: unknown, { enrollmentIds }: { enrollmentIds: string[] }) =>
        Promise.resolve({
          enrollments: enrollmentIds.length > 0 ? [reopened({ previousTotalAmount: 250 })] : [],
        })
    )

    expect(await commitReinstateStudent(scope, input, deps)).toBe('staleDraft')
  })

  it('refuses a payment recorded or cancelled since the preview', async () => {
    undoDeparture.mockImplementation(
      (_tx: unknown, { enrollmentIds }: { enrollmentIds: string[] }) =>
        Promise.resolve({
          enrollments: enrollmentIds.length > 0 ? [reopened({ paid: 300 })] : [],
        })
    )

    expect(await commitReinstateStudent(scope, input, deps)).toBe('staleDraft')
    expect(tx.mcpDraft.updateMany).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledWith('school-1', input.draftId)
    expect(syncRosters).not.toHaveBeenCalled()
  })

  it('makes a student reinstated or an enrollment changed since the preview a stale plan', async () => {
    undoDeparture.mockResolvedValueOnce('notFound')
    expect(await commitReinstateStudent(scope, input, deps)).toBe('staleDraft')

    undoDeparture.mockResolvedValueOnce('departureNotFound')
    expect(await commitReinstateStudent(scope, input, deps)).toBe('staleDraft')
    expect(release).toHaveBeenCalledTimes(2)
    expect(syncRosters).not.toHaveBeenCalled()
  })

  it('returns a business refusal as is and writes nothing', async () => {
    undoDeparture.mockResolvedValueOnce('classFull')

    expect(await commitReinstateStudent(scope, input, deps)).toBe('classFull')
    expect(undoDeparture).toHaveBeenCalledTimes(1)
    expect(tx.mcpDraft.updateMany).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledWith('school-1', input.draftId)
  })

  it('replays the stored result without writing again', async () => {
    claim.mockResolvedValue({ count: 0 })
    findById.mockResolvedValue(
      storedDraft(resolved, { status: 'COMMITTED', result: { students: [] } })
    )

    expect(await commitReinstateStudent(scope, input, deps)).toEqual({ students: [] })
    expect(transaction).not.toHaveBeenCalled()
    expect(undoDeparture).not.toHaveBeenCalled()
    expect(syncRosters).not.toHaveBeenCalled()
  })

  it('does not find a draft proposed by another administrator', async () => {
    claim.mockResolvedValue({ count: 0 })
    findById.mockResolvedValue(storedDraft(resolved, { userId: 'user-2', status: 'PENDING' }))

    expect(await commitReinstateStudent(scope, input, deps)).toBe('draftNotFound')
    expect(transaction).not.toHaveBeenCalled()
  })
})
