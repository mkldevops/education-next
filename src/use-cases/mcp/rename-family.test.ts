import { describe, expect, it, vi } from 'vitest'
import { renameFamilyFromMcp } from './rename-family'

const id = '123e4567-e89b-12d3-a456-426614174000'

describe('renameFamilyFromMcp', () => {
  it('renames only the family name, in the caller school', async () => {
    // GIVEN
    const update = vi.fn().mockResolvedValue({ id, name: 'BEN SAID YOUSSOUF' })

    // WHEN
    const result = await renameFamilyFromMcp(
      { schoolId: 'school-a' },
      { id, name: ' BEN SAID YOUSSOUF ' },
      update
    )

    // THEN
    expect(update).toHaveBeenCalledWith({ id, name: 'BEN SAID YOUSSOUF', schoolId: 'school-a' })
    expect(result).toEqual({ id, name: 'BEN SAID YOUSSOUF' })
  })

  it('refuses a blank name', async () => {
    // GIVEN
    const update = vi.fn()

    // WHEN
    const result = await renameFamilyFromMcp({ schoolId: 'school-a' }, { id, name: ' ' }, update)

    // THEN
    expect(result).toBe('validationError')
    expect(update).not.toHaveBeenCalled()
  })

  it('forwards notFound for a family of another school', async () => {
    // GIVEN
    const update = vi.fn().mockResolvedValue('notFound')

    // WHEN
    const result = await renameFamilyFromMcp({ schoolId: 'school-a' }, { id, name: 'X' }, update)

    // THEN
    expect(result).toBe('notFound')
  })
})
