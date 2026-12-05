import { describe, expect, it, vi } from 'vitest'
import { findStudentsFromMcp } from './find-students'

const row = {
  id: 'student-1',
  person: {
    id: 'person-1',
    name: 'Ali',
    lastname: 'Madi',
    families: [{ family: { id: 'family-1', name: 'Madi' } }],
  },
  enrollments: [
    {
      id: 'enr-1',
      status: 'ACTIVE',
      plan: { id: 'plan-1', name: 'Annuel' },
      classAssignments: [{ classPeriod: { id: 'cp-1', name: 'CP A' } }],
    },
  ],
}

describe('findStudentsFromMcp', () => {
  it('flattens the student, its families and its open enrollments with their class', async () => {
    const findStudents = vi.fn().mockResolvedValue([row])

    const result = await findStudentsFromMcp({ schoolId: 'school-1' }, { query: 'ali madi' }, {
      findStudents,
    } as never)

    expect(findStudents).toHaveBeenCalledWith('school-1', 'ali madi', 10)
    expect(result).toEqual([
      {
        id: 'student-1',
        personId: 'person-1',
        name: 'Ali',
        lastname: 'Madi',
        archived: false,
        families: [{ id: 'family-1', name: 'Madi' }],
        enrollments: [
          {
            id: 'enr-1',
            status: 'ACTIVE',
            plan: { id: 'plan-1', name: 'Annuel' },
            classes: [{ id: 'cp-1', name: 'CP A' }],
          },
        ],
      },
    ])
  })

  it('does not read archived students unless asked', async () => {
    const findStudents = vi.fn().mockResolvedValue([])
    const findArchivedStudents = vi.fn()

    await findStudentsFromMcp({ schoolId: 'school-1' }, { query: 'ali' }, {
      findStudents,
      findArchivedStudents,
    } as never)

    expect(findArchivedStudents).not.toHaveBeenCalled()
  })

  it('adds archived students with their departure and closed enrollment', async () => {
    const findStudents = vi.fn().mockResolvedValue([row])
    const findArchivedStudents = vi.fn().mockResolvedValue([
      {
        id: 'student-2',
        leftAt: new Date('2026-11-14T09:30:00.000Z'),
        formerClassLabel: null,
        person: {
          id: 'person-2',
          name: 'Nahla',
          lastname: 'Madi',
          families: [{ family: { id: 'family-1', name: 'Madi' } }],
        },
        enrollments: [
          {
            id: 'enr-2',
            status: 'COMPLETED',
            endMonth: new Date('2026-11-01T00:00:00.000Z'),
            plan: { id: 'plan-1', name: 'Annuel' },
            classAssignments: [
              {
                classPeriod: {
                  id: 'cp-1',
                  name: 'CP A',
                  period: { id: 'period-1', name: '2026-2027' },
                },
              },
            ],
          },
        ],
      },
    ])

    const result = await findStudentsFromMcp(
      { schoolId: 'school-1' },
      { query: 'madi', includeArchived: true },
      { findStudents, findArchivedStudents } as never
    )

    expect(findArchivedStudents).toHaveBeenCalledWith('school-1', 'madi', 10)
    expect(result).toHaveLength(2)
    expect(result[1]).toEqual({
      id: 'student-2',
      personId: 'person-2',
      name: 'Nahla',
      lastname: 'Madi',
      archived: true,
      leftAt: '2026-11-14',
      formerClassLabel: null,
      families: [{ id: 'family-1', name: 'Madi' }],
      enrollments: [
        {
          id: 'enr-2',
          status: 'COMPLETED',
          endMonth: '2026-11',
          plan: { id: 'plan-1', name: 'Annuel' },
          classes: [{ id: 'cp-1', name: 'CP A' }],
          period: { id: 'period-1', name: '2026-2027' },
        },
      ],
    })
  })

  it('rejects a one-letter query', async () => {
    const findStudents = vi.fn()

    expect(
      await findStudentsFromMcp({ schoolId: 'school-1' }, { query: 'a' }, { findStudents } as never)
    ).toBe('validationError')
    expect(findStudents).not.toHaveBeenCalled()
  })
})
