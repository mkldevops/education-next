import { beforeEach, describe, expect, it, vi } from 'vitest'

const create = vi.fn()

vi.mock('@/gateways/mcp-draft-gateway', () => ({ mcpDraftGateway: { create } }))
vi.mock('@/lib/db', () => ({ db: {}, dbArchived: {} }))

const { previewReinstateStudent } = await import('./preview-reinstate-student')

const NAHLA = '11111111-1111-4111-8111-111111111111'
const KARIM = '22222222-2222-4222-8222-222222222222'
const OTHER_SCHOOL = '99999999-9999-4999-8999-999999999999'

const scope = {
  schoolId: 'school-1',
  userId: 'user-1',
  paymentsEnabled: true,
  owner: { kind: 'ADMIN_SESSION' as const, userId: 'user-1' },
}

function archived(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    leftAt: new Date('2026-11-10T09:00:00.000Z'),
    person: { name, lastname: 'KARIM' },
    childcareSubscriptions: [],
    mealAccounts: [],
    ...extra,
  }
}

const runningPeriod = {
  id: 'period-1',
  name: '2026-2027',
  startAt: new Date('2026-09-01T00:00:00.000Z'),
  endAt: new Date('2099-06-30T00:00:00.000Z'),
}
const endedPeriod = {
  id: 'period-0',
  name: '2025-2026',
  startAt: new Date('2025-09-01T00:00:00.000Z'),
  endAt: new Date('2026-06-30T00:00:00.000Z'),
}

function enrollment(id: string, overrides: Record<string, unknown> = {}) {
  const {
    period = runningPeriod,
    classActive = true,
    endAt = new Date('2026-11-10T09:00:00.000Z'),
    ...rest
  } = overrides
  return {
    id,
    status: 'COMPLETED',
    endMonth: new Date('2026-11-01T00:00:00.000Z'),
    totalAmount: 300,
    discount: 100,
    startMonth: null,
    firstInstallmentAmount: null,
    writeOffAmount: null,
    plan: { id: 'plan-1', name: 'Annuel', amount: 1000, paymentSchedule: null, isActive: true },
    payments: [{ amount: 200 }],
    classAssignments: [
      {
        id: `assignment-${id}`,
        endAt,
        classPeriod: { id: 'class-1', name: 'CP A', isActive: classActive, capacity: 20, period },
      },
    ],
    ...rest,
  }
}

function deps(options: {
  archived?: ReturnType<typeof archived>[]
  active?: { id: string; person: { name: string; lastname: string } }[]
  enrollments?: Record<string, ReturnType<typeof enrollment>[]>
  restored?: number | string
  enrolled?: number
}) {
  return {
    readGw: {
      findArchivedStudentsByIds: vi.fn().mockResolvedValue(options.archived ?? []),
      findStudentIdentities: vi.fn().mockResolvedValue(options.active ?? []),
    },
    findEnrollments: vi.fn((_schoolId: string, studentId: string) =>
      Promise.resolve(options.enrollments?.[studentId] ?? [])
    ),
    restoredTotal: vi.fn().mockResolvedValue(options.restored ?? 900),
    countEnrolled: vi.fn().mockResolvedValue(options.enrolled ?? 5),
    regionalSettings: vi.fn().mockResolvedValue({ currency: 'EUR', timeZone: 'Europe/Paris' }),
  }
}

function preview(
  input: Record<string, unknown>,
  injected: ReturnType<typeof deps>,
  callerScope = scope
) {
  return previewReinstateStudent(callerScope, input as never, injected as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  create.mockResolvedValue({ id: 'draft-1' })
})

describe('previewReinstateStudent', () => {
  it('reopens the enrollment the departure closed, with the remaining due before and after', async () => {
    const injected = deps({
      archived: [archived(NAHLA, 'Nahla')],
      enrollments: { [NAHLA]: [enrollment('enrollment-1')] },
    })

    const result = await preview({ studentIds: [NAHLA] }, injected)

    expect(injected.readGw.findArchivedStudentsByIds).toHaveBeenCalledWith('school-1', [NAHLA])
    expect(injected.findEnrollments).toHaveBeenCalledWith('school-1', NAHLA)
    expect(result).toMatchObject({
      draftId: 'draft-1',
      blockers: [],
      warnings: [],
      plan: {
        tool: 'reinstate_student',
        currency: 'EUR',
        students: [
          {
            id: NAHLA,
            name: 'Nahla KARIM',
            leftAt: '2026-11-10T09:00:00.000Z',
            mode: 'undoDeparture',
            nextStep: null,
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
          },
        ],
      },
    })
    expect(create).toHaveBeenCalledWith(
      'school-1',
      expect.objectContaining({ owner: scope.owner, tool: 'reinstate_student' })
    )
  })

  it('points to a new enrollment when the period left has ended', async () => {
    const injected = deps({
      archived: [archived(NAHLA, 'Nahla')],
      enrollments: { [NAHLA]: [enrollment('enrollment-0', { period: endedPeriod })] },
    })

    const result = await preview({ studentIds: [NAHLA] }, injected)

    expect(result).toMatchObject({
      draftId: 'draft-1',
      plan: {
        students: [
          {
            id: NAHLA,
            mode: 'reinstateOnly',
            notResumed: [],
            enrollments: [],
            nextStep: 'preview_enroll_family',
          },
        ],
      },
    })
    expect(injected.restoredTotal).not.toHaveBeenCalled()
  })

  it('asks for nothing more when an enrollment is still open in a running period', async () => {
    const injected = deps({
      archived: [archived(NAHLA, 'Nahla')],
      enrollments: {
        [NAHLA]: [
          enrollment('enrollment-open', { status: 'ACTIVE', endMonth: null, endAt: null }),
          enrollment('enrollment-closed'),
        ],
      },
    })

    const result = await preview({ studentIds: [NAHLA] }, injected)

    expect(result).toMatchObject({
      plan: { students: [{ mode: 'reinstateOnly', enrollments: [], nextStep: null }] },
    })
  })

  it('leaves the amounts out when payments are off', async () => {
    const injected = deps({
      archived: [archived(NAHLA, 'Nahla')],
      enrollments: { [NAHLA]: [enrollment('enrollment-1')] },
    })

    const result = await preview({ studentIds: [NAHLA] }, injected, {
      ...scope,
      paymentsEnabled: false,
    })

    expect(result).toMatchObject({ draftId: 'draft-1' })
    expect(JSON.stringify(result)).not.toMatch(/pricing|currency|totalAmount|remaining/)
  })

  it('warns that meals, childcare and a write-off do not come back', async () => {
    const injected = deps({
      archived: [
        archived(NAHLA, 'Nahla', {
          mealAccounts: [{ id: 'meal-1' }],
          childcareSubscriptions: [{ endMonth: new Date('2026-11-01T00:00:00.000Z') }],
        }),
      ],
      enrollments: {
        [NAHLA]: [
          enrollment('enrollment-1', {
            totalAmount: 200,
            writeOffAmount: 100,
            plan: {
              id: 'plan-1',
              name: 'Annuel',
              amount: 1000,
              paymentSchedule: null,
              isActive: false,
            },
          }),
        ],
      },
    })

    const result = await preview({ studentIds: [NAHLA] }, injected)

    expect(result).toMatchObject({
      draftId: 'draft-1',
      warnings: [
        { value: 'Nahla KARIM · CP A', reason: 'planArchived' },
        { value: 'Nahla KARIM · CP A', reason: 'writeOffCancelled' },
        { value: 'Nahla KARIM', reason: 'mealsNotResumed' },
        { value: 'Nahla KARIM', reason: 'childcareNotResumed' },
      ],
      plan: {
        students: [
          {
            notResumed: ['meals', 'childcare'],
            enrollments: [
              { pricing: { before: { totalAmount: 200, remaining: 0, writeOffAmount: 100 } } },
            ],
          },
        ],
      },
    })
  })

  it('blocks a class too full for every return of the draft', async () => {
    const injected = deps({
      archived: [archived(NAHLA, 'Nahla'), archived(KARIM, 'Mouhammad')],
      enrollments: {
        [NAHLA]: [enrollment('enrollment-1')],
        [KARIM]: [enrollment('enrollment-2')],
      },
      enrolled: 19,
    })

    const result = await preview({ studentIds: [NAHLA, KARIM] }, injected)

    expect(injected.countEnrolled).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      draftId: null,
      blockers: [{ field: 'studentIds', value: 'CP A', reason: 'classFull' }],
    })
    expect(create).not.toHaveBeenCalled()
  })

  it('takes no seat for an assignment the departure never closed', async () => {
    const injected = deps({
      archived: [archived(NAHLA, 'Nahla')],
      enrollments: { [NAHLA]: [enrollment('enrollment-1', { endAt: null })] },
      enrolled: 20,
    })

    const result = await preview({ studentIds: [NAHLA] }, injected)

    expect(injected.countEnrolled).not.toHaveBeenCalled()
    expect(result).toMatchObject({ draftId: 'draft-1' })
  })

  it('blocks an archived class, a refused total and a total below what was paid', async () => {
    const archivedClass = deps({
      archived: [archived(NAHLA, 'Nahla')],
      enrollments: { [NAHLA]: [enrollment('enrollment-1', { classActive: false })] },
    })
    const refused = deps({
      archived: [archived(NAHLA, 'Nahla')],
      enrollments: { [NAHLA]: [enrollment('enrollment-1')] },
      restored: 'discountExceedsPlan',
    })
    const overpaid = deps({
      archived: [archived(NAHLA, 'Nahla')],
      enrollments: { [NAHLA]: [enrollment('enrollment-1')] },
      restored: 150,
    })

    expect(await preview({ studentIds: [NAHLA] }, archivedClass)).toMatchObject({
      draftId: null,
      blockers: [{ value: 'Nahla KARIM · CP A', reason: 'classArchived' }],
    })
    expect(await preview({ studentIds: [NAHLA] }, refused)).toMatchObject({
      draftId: null,
      blockers: [{ value: 'Nahla KARIM · CP A', reason: 'discountExceedsPlan' }],
    })
    expect(await preview({ studentIds: [NAHLA] }, overpaid)).toMatchObject({
      draftId: null,
      blockers: [{ value: 'Nahla KARIM · CP A', reason: 'totalBelowPaid' }],
    })
    expect(create).not.toHaveBeenCalled()
  })

  it('blocks a student of another school as unknown, and an active one as such', async () => {
    const injected = deps({
      archived: [archived(NAHLA, 'Nahla')],
      active: [{ id: KARIM, person: { name: 'Mouhammad', lastname: 'KARIM' } }],
    })

    const result = await preview({ studentIds: [NAHLA, KARIM, OTHER_SCHOOL] }, injected)

    expect(injected.readGw.findStudentIdentities).toHaveBeenCalledWith('school-1', [
      KARIM,
      OTHER_SCHOOL,
    ])
    expect(result).toMatchObject({
      draftId: null,
      blockers: [
        { field: 'studentIds', value: 'Mouhammad KARIM', reason: 'alreadyActive' },
        { field: 'studentIds', value: OTHER_SCHOOL, reason: 'notFound' },
      ],
    })
    expect(injected.findEnrollments).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('refuses a malformed input before any read', async () => {
    const injected = deps({})

    expect(await preview({ studentIds: [] }, injected)).toBe('validationError')
    expect(await preview({ studentIds: ['nahla'] }, injected)).toBe('validationError')
    expect(injected.readGw.findArchivedStudentsByIds).not.toHaveBeenCalled()
  })
})
