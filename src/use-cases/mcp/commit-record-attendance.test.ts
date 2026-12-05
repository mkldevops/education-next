import { beforeEach, describe, expect, it, vi } from 'vitest'

const claim = vi.fn()
const findById = vi.fn()
const reclaim = vi.fn()
const release = vi.fn()
const transaction = vi.fn()
const syncMeals = vi.fn()

const tx = {
  $queryRaw: vi.fn(),
  attendanceSession: { updateMany: vi.fn() },
  classAssignment: { findMany: vi.fn() },
  attendanceEntry: { updateMany: vi.fn(), create: vi.fn(), findMany: vi.fn() },
  mcpDraft: { updateMany: vi.fn() },
}

vi.mock('@/gateways/mcp-draft-gateway', () => ({
  mcpDraftGateway: { claim, findById, reclaim, release },
}))
vi.mock('@/lib/db', () => ({ db: { $transaction: transaction } }))
vi.mock('@/use-cases/meals/sync-meal-absences-from-attendance', () => ({
  syncMealAbsencesFromAttendance: vi.fn(),
}))

const { commitRecordAttendance } = await import('./commit-record-attendance')

const scope = {
  schoolId: 'school-1',
  userId: 'user-1',
  paymentsEnabled: true,
  owner: { kind: 'ADMIN_SESSION' as const, userId: 'user-1' },
}

const resolved = {
  tool: 'record_attendance',
  status: 'PRESENT',
  lateMinutes: null,
  calls: [
    {
      sessionId: 'call-1',
      date: '2026-11-21',
      class: { id: 'class-1', name: 'CP A' },
      callStatus: 'VALIDATED',
      students: [
        { id: 'student-1', name: 'Nahla KARIM', from: 'ABSENT' },
        { id: 'student-2', name: 'Mouhammad KARIM', from: null },
      ],
    },
    {
      sessionId: 'call-2',
      date: '2026-11-28',
      class: { id: 'class-1', name: 'CP A' },
      callStatus: 'DRAFT',
      students: [{ id: 'student-1', name: 'Nahla KARIM', from: 'NOT_RECORDED' }],
    },
  ],
}

const input = { draftId: '33333333-3333-4333-8333-333333333333', checksum: 'abcdef012345' }

function rosterRow(studentId: string, name: string, isActive = true) {
  return {
    enrollment: { studentId, student: { isActive, person: { name, lastname: 'KARIM' } } },
  }
}

const updatedAt = new Date('2026-12-05T10:00:00.000Z')

// Lignes déjà sur chaque appel, telles que l'aperçu les a lues.
function currentEntries(byCall: Record<string, { studentId: string; status: string }[]>) {
  tx.$queryRaw.mockImplementation((_sql: unknown, sessionId: string) =>
    Promise.resolve(byCall[sessionId] ?? [])
  )
}

const asPreviewed = {
  'call-1': [{ studentId: 'student-1', status: 'ABSENT' }],
  'call-2': [{ studentId: 'student-1', status: 'NOT_RECORDED' }],
}

beforeEach(() => {
  vi.clearAllMocks()
  claim.mockResolvedValue({ count: 1 })
  findById.mockResolvedValue({
    ownerKind: 'ADMIN_SESSION',
    keyId: null,
    userId: 'user-1',
    tool: 'record_attendance',
    checksum: input.checksum,
    resolved,
  })
  transaction.mockImplementation((run: (client: typeof tx) => unknown) => run(tx))
  tx.attendanceSession.updateMany.mockResolvedValue({ count: 1 })
  currentEntries(asPreviewed)
  tx.classAssignment.findMany.mockResolvedValue([
    rosterRow('student-1', 'Nahla'),
    rosterRow('student-2', 'Mouhammad'),
  ])
  tx.attendanceEntry.updateMany.mockImplementation(({ where }) =>
    Promise.resolve({ count: where.studentId === 'student-2' ? 0 : 1 })
  )
  tx.attendanceEntry.create.mockResolvedValue({})
  tx.attendanceEntry.findMany.mockResolvedValue([
    { attendanceSessionId: 'call-1', studentId: 'student-1', updatedAt },
    { attendanceSessionId: 'call-1', studentId: 'student-2', updatedAt },
    { attendanceSessionId: 'call-2', studentId: 'student-1', updatedAt },
  ])
  tx.mcpDraft.updateMany.mockResolvedValue({ count: 1 })
  syncMeals.mockResolvedValue('OK')
})

describe('commitRecordAttendance', () => {
  it('writes each presence in the scope school, signed by the caller', async () => {
    const result = await commitRecordAttendance(scope, input, { syncMeals })

    expect(tx.attendanceSession.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'call-1',
        schoolId: 'school-1',
        classPeriodId: 'class-1',
        occurredOn: new Date('2026-11-21T00:00:00.000Z'),
        status: 'VALIDATED',
      },
      data: { updatedById: 'user-1' },
    })
    expect(tx.attendanceEntry.updateMany).toHaveBeenCalledWith({
      where: { attendanceSessionId: 'call-1', studentId: 'student-1', schoolId: 'school-1' },
      data: expect.objectContaining({
        status: 'PRESENT',
        updatedById: 'user-1',
        lateMinutes: null,
      }),
    })
    expect(tx.attendanceEntry.create).toHaveBeenCalledTimes(1)
    expect(tx.attendanceEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        schoolId: 'school-1',
        attendanceSessionId: 'call-1',
        studentId: 'student-2',
        studentName: 'KARIM Mouhammad',
        status: 'PRESENT',
        updatedById: 'user-1',
      }),
    })
    expect(result).toMatchObject({
      status: 'PRESENT',
      updatedById: 'user-1',
      calls: [
        {
          sessionId: 'call-1',
          callStatus: 'VALIDATED',
          students: [
            { id: 'student-1', added: false, updatedAt: updatedAt.toISOString() },
            { id: 'student-2', added: true, updatedAt: updatedAt.toISOString() },
          ],
        },
        { sessionId: 'call-2', callStatus: 'DRAFT' },
      ],
    })
    expect(tx.mcpDraft.updateMany).toHaveBeenCalledWith({
      where: { id: input.draftId, schoolId: 'school-1' },
      data: { result },
    })
  })

  it('re-syncs the meals of a corrected validated call only', async () => {
    await commitRecordAttendance(scope, input, { syncMeals })

    expect(syncMeals).toHaveBeenCalledTimes(1)
    expect(syncMeals).toHaveBeenCalledWith({
      schoolId: 'school-1',
      sessionId: 'call-1',
      recordedById: 'user-1',
    })
  })

  it('keeps the presences when the meal sync fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    syncMeals.mockRejectedValue(new Error('boom'))

    const result = await commitRecordAttendance(scope, input, { syncMeals })

    expect(result).toMatchObject({ status: 'PRESENT' })
    expect(release).not.toHaveBeenCalled()
    error.mockRestore()
  })

  it('refuses a call cancelled, validated or reopened since the preview', async () => {
    tx.attendanceSession.updateMany.mockResolvedValue({ count: 0 })

    expect(await commitRecordAttendance(scope, input, { syncMeals })).toBe('staleDraft')
    expect(tx.attendanceEntry.updateMany).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledWith('school-1', input.draftId)
    expect(syncMeals).not.toHaveBeenCalled()
  })

  it('refuses a student archived or moved out of the class since the preview', async () => {
    tx.classAssignment.findMany.mockResolvedValue([
      rosterRow('student-1', 'Nahla', false),
      rosterRow('student-2', 'Mouhammad'),
    ])

    expect(await commitRecordAttendance(scope, input, { syncMeals })).toBe('staleDraft')
    expect(tx.attendanceEntry.updateMany).not.toHaveBeenCalled()
    expect(tx.attendanceEntry.create).not.toHaveBeenCalled()
  })

  it('refuses to overwrite a status entered since the preview', async () => {
    currentEntries({ ...asPreviewed, 'call-1': [{ studentId: 'student-1', status: 'LATE' }] })

    expect(await commitRecordAttendance(scope, input, { syncMeals })).toBe('staleDraft')
    expect(tx.attendanceEntry.updateMany).not.toHaveBeenCalled()
    expect(tx.attendanceEntry.create).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledWith('school-1', input.draftId)
    expect(syncMeals).not.toHaveBeenCalled()
  })

  it('refuses a student put on the list since the preview planned to add them', async () => {
    currentEntries({
      ...asPreviewed,
      'call-1': [
        { studentId: 'student-1', status: 'ABSENT' },
        { studentId: 'student-2', status: 'NOT_RECORDED' },
      ],
    })

    expect(await commitRecordAttendance(scope, input, { syncMeals })).toBe('staleDraft')
    expect(tx.attendanceEntry.updateMany).not.toHaveBeenCalled()
    expect(tx.attendanceEntry.create).not.toHaveBeenCalled()
  })

  it('refuses a line that left the call since the preview', async () => {
    currentEntries({ ...asPreviewed, 'call-1': [] })

    expect(await commitRecordAttendance(scope, input, { syncMeals })).toBe('staleDraft')
    expect(tx.attendanceEntry.updateMany).not.toHaveBeenCalled()
    expect(tx.attendanceEntry.create).not.toHaveBeenCalled()
  })

  it('locks the lines it compares, in the scope school', async () => {
    await commitRecordAttendance(scope, input, { syncMeals })

    const [sql, sessionId, schoolId] = tx.$queryRaw.mock.calls[0]
    expect(sql.join('?')).toMatch(/FROM "AttendanceEntry"[\s\S]*"schoolId" = \?[\s\S]*FOR UPDATE/)
    expect([sessionId, schoolId]).toEqual(['call-1', 'school-1'])
  })

  it('replays the stored result without writing again', async () => {
    claim.mockResolvedValue({ count: 0 })
    findById.mockResolvedValue({
      ownerKind: 'ADMIN_SESSION',
      keyId: null,
      userId: 'user-1',
      tool: 'record_attendance',
      checksum: input.checksum,
      status: 'COMMITTED',
      result: { status: 'PRESENT', calls: [] },
      resolved,
    })

    expect(await commitRecordAttendance(scope, input, { syncMeals })).toEqual({
      status: 'PRESENT',
      calls: [],
    })
    expect(transaction).not.toHaveBeenCalled()
    expect(syncMeals).not.toHaveBeenCalled()
  })

  it('does not find a draft proposed by another administrator', async () => {
    claim.mockResolvedValue({ count: 0 })
    findById.mockResolvedValue({
      ownerKind: 'ADMIN_SESSION',
      keyId: null,
      userId: 'user-2',
      tool: 'record_attendance',
      checksum: input.checksum,
      status: 'PENDING',
      resolved,
    })

    expect(await commitRecordAttendance(scope, input, { syncMeals })).toBe('draftNotFound')
    expect(transaction).not.toHaveBeenCalled()
  })
})
