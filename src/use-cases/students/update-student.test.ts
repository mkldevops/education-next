import { beforeEach, describe, expect, it } from 'vitest'
import { updateStudent } from './update-student'

type Gateway = Parameters<typeof updateStudent>[1]

class StudentGatewaySpy {
  studentToReturn: { id: string; person: Record<string, unknown> } | null = null
  updatedSchoolId: string | null = null
  updatedId: string | null = null
  updatedData: unknown = null

  async findById() {
    return this.studentToReturn
  }

  async update(schoolId: string, id: string, data: unknown) {
    this.updatedSchoolId = schoolId
    this.updatedId = id
    this.updatedData = data
    const existing = this.studentToReturn || {}
    return { id, ...existing, ...(data as object) } as Record<string, unknown>
  }

  async create() {
    return {} as never
  }

  async list() {
    return []
  }

  async findByFamily() {
    return []
  }
}

describe('updateStudent', () => {
  let gateway: StudentGatewaySpy

  beforeEach(() => {
    gateway = new StudentGatewaySpy()
    gateway.studentToReturn = { id: 'student-123', person: {} }
  })

  it('fails validation when input is invalid', async () => {
    // GIVEN
    const input = { schoolId: 'school-1', id: 'invalid-uuid' }

    // WHEN
    const result = await updateStudent(input, gateway as unknown as Gateway)

    // THEN
    expect(result).toBe('validationError')
  })

  it('fails when student not found', async () => {
    // GIVEN
    gateway.studentToReturn = null
    const input = { schoolId: 'school-1', id: '123e4567-e89b-12d3-a456-426614174000' }

    // WHEN
    const result = await updateStudent(input, gateway as unknown as Gateway)

    // THEN
    expect(result).toBe('notFound')
  })

  it('fails when birthday is in the future', async () => {
    // GIVEN
    const input = {
      schoolId: 'school-1',
      id: '123e4567-e89b-12d3-a456-426614174000',
      birthday: new Date('2050-01-01'),
    }

    // WHEN
    const result = await updateStudent(input, gateway as unknown as Gateway)

    // THEN
    expect(result).toBe('validationError')
  })

  it('updates student with valid birthday', async () => {
    // GIVEN
    const input = {
      schoolId: 'school-1',
      id: '123e4567-e89b-12d3-a456-426614174000',
      birthday: new Date('2010-01-01'),
    }

    // WHEN
    const result = await updateStudent(input, gateway as unknown as Gateway)

    // THEN
    expect(result).toHaveProperty('id', 'student-123')
  })

  it('updates student without birthday', async () => {
    // GIVEN
    const input = {
      schoolId: 'school-1',
      id: '123e4567-e89b-12d3-a456-426614174000',
      allergies: 'peanuts',
    }

    // WHEN
    const result = await updateStudent(input, gateway as unknown as Gateway)

    // THEN
    expect(result).toHaveProperty('id', 'student-123')
  })

  it('clears a birthday sent as null instead of dating it 1970', async () => {
    // GIVEN
    const input = {
      schoolId: 'school-1',
      id: '123e4567-e89b-12d3-a456-426614174000',
      birthday: null,
    }

    // WHEN
    await updateStudent(input, gateway as unknown as Gateway)

    // THEN
    expect(gateway.updatedData).toMatchObject({ birthday: null })
  })

  it('calls update with correct data', async () => {
    // GIVEN
    const input = {
      schoolId: 'school-1',
      id: '123e4567-e89b-12d3-a456-426614174000',
      birthplace: 'Paris',
      allergies: 'shellfish',
    }

    // WHEN
    await updateStudent(input, gateway as unknown as Gateway)

    // THEN
    expect(gateway.updatedSchoolId).toBe(input.schoolId)
    expect(gateway.updatedId).toBe(input.id)
    expect(gateway.updatedData).toMatchObject({
      birthplace: 'Paris',
      allergies: 'shellfish',
    })
  })

  it('excludes id from update data', async () => {
    // GIVEN
    const input = {
      schoolId: 'school-1',
      id: '123e4567-e89b-12d3-a456-426614174000',
      healthNotes: 'Asthmatic',
    }

    // WHEN
    await updateStudent(input, gateway as unknown as Gateway)

    // THEN
    expect(gateway.updatedData).not.toHaveProperty('id')
    expect(gateway.updatedData).not.toHaveProperty('schoolId')
  })

  it('renames the student through its person without touching other fields', async () => {
    // GIVEN
    const input = {
      schoolId: 'school-1',
      id: '123e4567-e89b-12d3-a456-426614174000',
      name: ' Karima Zakiat ',
      lastname: 'Karim',
    }

    // WHEN
    await updateStudent(input, gateway as unknown as Gateway)

    // THEN
    expect(gateway.updatedData).toEqual({
      person: { update: { name: 'Karima Zakiat', lastname: 'Karim' } },
    })
  })

  it('rejects a blank last name', async () => {
    // GIVEN
    const input = {
      schoolId: 'school-1',
      id: '123e4567-e89b-12d3-a456-426614174000',
      lastname: '   ',
    }

    // WHEN
    const result = await updateStudent(input, gateway as unknown as Gateway)

    // THEN
    expect(result).toBe('validationError')
  })
})
