// @vitest-environment node

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PrismaClient } from '@/generated/prisma/client'
import { createUnguardedArchivedClient } from '@/lib/db'
import { updateStudent } from './update-student'

const databaseUrl = process.env.DATABASE_URL

let raw: PrismaClient
let schoolId: string
let otherSchoolId: string
let studentId: string
let personId: string

describe.skipIf(!databaseUrl)('updateStudent rename', () => {
  beforeAll(async () => {
    raw = createUnguardedArchivedClient()
    const suffix = `${Date.now().toString(36)}-rename`
    const [school, otherSchool] = await Promise.all([
      raw.school.create({ data: { name: `rename ${suffix}`, slug: `rename-${suffix}` } }),
      raw.school.create({ data: { name: `other ${suffix}`, slug: `other-${suffix}` } }),
    ])
    schoolId = school.id
    otherSchoolId = otherSchool.id
    const person = await raw.person.create({
      data: { schoolId, name: 'Karima', lastname: 'Zakiat Karim' },
    })
    personId = person.id
    const student = await raw.student.create({
      data: { schoolId, personId, snackAuthorization: true, allergies: 'peanuts' },
    })
    studentId = student.id
  })

  afterAll(async () => {
    await raw.student.deleteMany({ where: { schoolId } })
    await raw.person.deleteMany({ where: { schoolId } })
    await raw.school.deleteMany({ where: { id: { in: [schoolId, otherSchoolId] } } })
    await raw.$disconnect()
  })

  it('refuses a rename from another school', async () => {
    // WHEN
    const result = await updateStudent({ schoolId: otherSchoolId, id: studentId, name: 'X' })

    // THEN
    expect(result).toBe('notFound')
    expect(await raw.person.findUnique({ where: { id: personId } })).toMatchObject({
      name: 'Karima',
    })
  })

  it('renames the person and keeps the student fields', async () => {
    // WHEN
    await updateStudent({ schoolId, id: studentId, name: 'Karima Zakiat', lastname: 'KARIM' })

    // THEN
    const student = await raw.student.findUnique({
      where: { id: studentId },
      include: { person: true },
    })
    expect(student?.person).toMatchObject({ name: 'Karima Zakiat', lastname: 'KARIM' })
    expect(student).toMatchObject({ snackAuthorization: true, allergies: 'peanuts' })
  })
})
