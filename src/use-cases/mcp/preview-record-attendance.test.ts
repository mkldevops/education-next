import { beforeEach, describe, expect, it, vi } from 'vitest'

const create = vi.fn()

vi.mock('@/gateways/mcp-draft-gateway', () => ({ mcpDraftGateway: { create } }))
vi.mock('@/lib/db', () => ({ db: {}, dbArchived: {} }))

const { previewRecordAttendance } = await import('./preview-record-attendance')

const NAHLA = '11111111-1111-4111-8111-111111111111'
const KARIM = '22222222-2222-4222-8222-222222222222'
const CLASS = '33333333-3333-4333-8333-333333333333'

const scope = {
  schoolId: 'school-1',
  userId: 'user-1',
  paymentsEnabled: true,
  owner: { kind: 'ADMIN_SESSION' as const, userId: 'user-1' },
}

const identities = [
  { id: NAHLA, person: { name: 'Nahla', lastname: 'KARIM' } },
  { id: KARIM, person: { name: 'Mouhammad', lastname: 'KARIM' } },
]

function assignment(studentId: string, startAt = '2026-09-01', endAt: string | null = null) {
  return {
    startAt: new Date(`${startAt}T08:00:00.000Z`),
    endAt: endAt ? new Date(`${endAt}T08:00:00.000Z`) : null,
    classPeriod: { id: CLASS, name: 'CP A' },
    enrollment: { studentId },
  }
}

function call(
  id: string,
  date: string,
  status: 'DRAFT' | 'VALIDATED' | 'CANCELLED',
  entries: { studentId: string; status: string; lateMinutes: number | null }[] = []
) {
  return {
    id,
    classPeriodId: CLASS,
    occurredOn: new Date(`${date}T00:00:00.000Z`),
    status,
    entries,
  }
}

function gateways(options: {
  enabled?: string
  students?: typeof identities
  assignments?: ReturnType<typeof assignment>[]
  sessions?: ReturnType<typeof call>[]
}) {
  const read = {
    findStudentIdentities: vi.fn().mockResolvedValue(options.students ?? identities),
    listRosterAssignments: vi
      .fn()
      .mockResolvedValue(options.assignments ?? [assignment(NAHLA), assignment(KARIM)]),
    listAttendanceSessionsOn: vi.fn().mockResolvedValue(options.sessions ?? []),
  }
  const config = { get: vi.fn().mockResolvedValue({ value: options.enabled ?? 'true' }) }
  return { read, config }
}

function preview(input: Record<string, unknown>, gw: ReturnType<typeof gateways>) {
  return previewRecordAttendance(scope, input as never, gw.read as never, gw.config as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  create.mockResolvedValue({ id: 'draft-1' })
})

describe('previewRecordAttendance', () => {
  it('plans one write per opened call, adding a student missing from its list', async () => {
    const gw = gateways({
      sessions: [
        call('call-1', '2026-11-21', 'VALIDATED', [
          { studentId: NAHLA, status: 'ABSENT', lateMinutes: null },
        ]),
        call('call-2', '2026-11-28', 'DRAFT'),
      ],
    })

    const result = await preview(
      { studentIds: [NAHLA, KARIM], dates: ['2026-11-28', '2026-11-21'], status: 'PRESENT' },
      gw
    )

    expect(gw.read.findStudentIdentities).toHaveBeenCalledWith('school-1', [NAHLA, KARIM])
    expect(gw.read.listRosterAssignments).toHaveBeenCalledWith(
      'school-1',
      [NAHLA, KARIM],
      undefined
    )
    expect(result).toMatchObject({
      draftId: 'draft-1',
      blockers: [],
      plan: {
        tool: 'record_attendance',
        status: 'PRESENT',
        lateMinutes: null,
        notRecorded: [],
        calls: [
          {
            sessionId: 'call-1',
            date: '2026-11-21',
            class: { id: CLASS, name: 'CP A' },
            callStatus: 'VALIDATED',
            students: [
              { id: NAHLA, name: 'Nahla KARIM', from: 'ABSENT' },
              { id: KARIM, name: 'Mouhammad KARIM', from: null },
            ],
          },
          { sessionId: 'call-2', date: '2026-11-28', callStatus: 'DRAFT' },
        ],
      },
    })
    expect(result).toMatchObject({
      warnings: [{ field: 'dates', value: '2026-11-21 · CP A', reason: 'validatedCallCorrected' }],
    })
    expect(create).toHaveBeenCalledWith(
      'school-1',
      expect.objectContaining({ owner: scope.owner, tool: 'record_attendance' })
    )
  })

  it('never opens a call: a day without one is a warning, and nothing to write blocks', async () => {
    const gw = gateways({ sessions: [call('call-x', '2026-11-28', 'CANCELLED')] })

    const result = await preview(
      { studentIds: [NAHLA], dates: ['2026-11-21', '2026-11-28'], status: 'PRESENT' },
      gw
    )

    expect(result).toMatchObject({
      draftId: null,
      warnings: [
        { field: 'dates', value: '2026-11-21 · CP A', reason: 'noCallOnDate' },
        { field: 'dates', value: '2026-11-28 · CP A', reason: 'callCancelled' },
      ],
      blockers: [{ field: 'dates', reason: 'nothingToRecord' }],
    })
    expect(create).not.toHaveBeenCalled()
  })

  it('skips a student already at the requested status', async () => {
    const gw = gateways({
      sessions: [
        call('call-1', '2026-11-21', 'DRAFT', [
          { studentId: NAHLA, status: 'PRESENT', lateMinutes: null },
        ]),
      ],
    })

    const result = await preview(
      { studentIds: [NAHLA, KARIM], dates: ['2026-11-21'], status: 'PRESENT' },
      gw
    )

    expect(result).toMatchObject({
      plan: { calls: [{ students: [{ id: KARIM, from: null }] }] },
      warnings: [
        { field: 'status', value: '2026-11-21 · CP A · Nahla KARIM', reason: 'alreadyRecorded' },
      ],
    })
  })

  it('leaves out a day the student was not in the class', async () => {
    const gw = gateways({
      assignments: [assignment(NAHLA, '2026-11-25')],
      students: [identities[0]],
      sessions: [call('call-1', '2026-11-21', 'DRAFT'), call('call-2', '2026-11-28', 'DRAFT')],
    })

    const result = await preview(
      { studentIds: [NAHLA], dates: ['2026-11-21', '2026-11-28'], status: 'ABSENT' },
      gw
    )

    expect(result).toMatchObject({
      plan: {
        notRecorded: [{ where: '2026-11-21 · Nahla KARIM', reason: 'studentNotInClass' }],
        calls: [{ sessionId: 'call-2', date: '2026-11-28' }],
      },
      warnings: [
        { field: 'studentIds', value: '2026-11-21 · Nahla KARIM', reason: 'studentNotInClass' },
      ],
    })
  })

  it('keeps in the plan the days it leaves aside, for the approval card', async () => {
    const gw = gateways({
      sessions: [call('call-x', '2026-11-21', 'CANCELLED'), call('call-2', '2026-12-05', 'DRAFT')],
    })

    const result = await preview(
      { studentIds: [NAHLA], dates: ['2026-11-21', '2026-11-28', '2026-12-05'], status: 'PRESENT' },
      gw
    )

    expect(result).toMatchObject({
      draftId: 'draft-1',
      plan: {
        notRecorded: [
          { where: '2026-11-21 · CP A', reason: 'callCancelled' },
          { where: '2026-11-28 · CP A', reason: 'noCallOnDate' },
        ],
        calls: [{ sessionId: 'call-2', date: '2026-12-05' }],
      },
    })
  })

  it('blocks a student the school does not know, without reading any call', async () => {
    const gw = gateways({ students: [identities[0]] })

    const result = await preview(
      { studentIds: [NAHLA, KARIM], dates: ['2026-11-21'], status: 'PRESENT' },
      gw
    )

    expect(result).toMatchObject({
      draftId: null,
      blockers: [{ field: 'studentIds', value: KARIM, reason: 'unknownStudent' }],
    })
    expect(gw.read.listAttendanceSessionsOn).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('keeps the minutes of a late arrival only', async () => {
    const gw = gateways({ sessions: [call('call-1', '2026-11-21', 'DRAFT')] })

    const late = await preview(
      { studentIds: [NAHLA], dates: ['2026-11-21'], status: 'LATE', lateMinutes: 10 },
      gw
    )
    const present = await preview(
      { studentIds: [NAHLA], dates: ['2026-11-21'], status: 'PRESENT', lateMinutes: 10 },
      gw
    )

    expect(late).toMatchObject({ plan: { status: 'LATE', lateMinutes: 10 } })
    expect(present).toMatchObject({ plan: { status: 'PRESENT', lateMinutes: null } })
  })

  it('is refused when attendance is off or the input malformed', async () => {
    const off = gateways({ enabled: 'false' })

    expect(
      await preview({ studentIds: [NAHLA], dates: ['2026-11-21'], status: 'PRESENT' }, off)
    ).toBe('notConfigured')
    expect(off.read.findStudentIdentities).not.toHaveBeenCalled()
    expect(await preview({ studentIds: [], dates: ['2026-11-21'], status: 'PRESENT' }, off)).toBe(
      'validationError'
    )
    expect(await preview({ studentIds: [NAHLA], dates: ['21/11'], status: 'PRESENT' }, off)).toBe(
      'validationError'
    )
  })
})
