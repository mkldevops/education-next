import { describe, expect, it, vi } from 'vitest'
import { updateStudentFromMcp } from './update-student'

const id = '123e4567-e89b-12d3-a456-426614174000'

describe('updateStudentFromMcp', () => {
  it('renames the student in the caller school only', async () => {
    // GIVEN
    const update = vi.fn().mockResolvedValue({ id })

    // WHEN
    const result = await updateStudentFromMcp(
      { schoolId: 'school-a' },
      { id, lastname: ' Martin Lefèvre ' },
      update
    )

    // THEN
    expect(update).toHaveBeenCalledWith({ id, lastname: 'Martin Lefèvre', schoolId: 'school-a' })
    expect(result).toEqual({ id, lastname: 'Martin Lefèvre' })
  })

  it('refuses a call that changes nothing', async () => {
    // GIVEN
    const update = vi.fn()

    // WHEN
    const result = await updateStudentFromMcp({ schoolId: 'school-a' }, { id }, update)

    // THEN
    expect(result).toBe('validationError')
    expect(update).not.toHaveBeenCalled()
  })

  it('forwards notFound for a student of another school', async () => {
    // GIVEN
    const update = vi.fn().mockResolvedValue('notFound')

    // WHEN
    const result = await updateStudentFromMcp(
      { schoolId: 'school-a' },
      { id, name: 'Amine' },
      update
    )

    // THEN
    expect(result).toBe('notFound')
  })
})
