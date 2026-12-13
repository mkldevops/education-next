// @vitest-environment node

import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { familyGateway } from '@/gateways/family-gateway'
import { personGateway } from '@/gateways/person-gateway'
import type { PrismaClient } from '@/generated/prisma/client'
import { createUnguardedArchivedClient } from '@/lib/db'
import { findStudentsFromMcp } from './find-students'

const databaseUrl = process.env.DATABASE_URL

let raw: PrismaClient
const schoolIds: string[] = []
let userId: string

it("n'est jamais ignoré silencieusement en intégration continue", () => {
  expect(Boolean(process.env.CI) && !databaseUrl).toBe(false)
})

describe.skipIf(!databaseUrl)('finding students regardless of accents', () => {
  async function seedStudent(schoolId: string, name: string, lastname: string, isActive = true) {
    const person = await raw.person.create({ data: { schoolId, name, lastname } })
    return raw.student.create({ data: { schoolId, personId: person.id, isActive } })
  }

  beforeAll(async () => {
    raw = createUnguardedArchivedClient()
    const suffix = randomUUID()
    userId = (await raw.user.create({ data: { email: `accents-${suffix}@test.invalid` } })).id
    for (const name of ['accents', 'accents-other']) {
      const school = await raw.school.create({
        data: { name: `${name} ${suffix}`, slug: `${name}-${suffix}` },
      })
      schoolIds.push(school.id)
    }
  })

  afterAll(async () => {
    if (!raw) return
    for (const schoolId of schoolIds) {
      await raw.student.deleteMany({ where: { schoolId } })
      await raw.family.deleteMany({ where: { schoolId } })
      await raw.person.deleteMany({ where: { schoolId } })
      await raw.school.delete({ where: { id: schoolId } })
    }
    if (userId) await raw.user.delete({ where: { id: userId } })
    await raw.$disconnect()
  })

  it('matches accented names typed without accents, and the reverse', async () => {
    const [schoolId, otherSchoolId] = schoolIds
    const djae = await seedStudent(schoolId, 'Djaé', 'Durand')
    const said = await seedStudent(schoolId, 'Lina', 'SAID')
    await seedStudent(schoolId, 'Hugo', 'Martin')
    await seedStudent(otherSchoolId, 'Djaé', 'Lefèvre')
    const archived = await seedStudent(schoolId, 'Noël', 'Durand', false)

    const byPlainWord = await findStudentsFromMcp({ schoolId }, { query: 'djae' })
    expect(Array.isArray(byPlainWord) && byPlainWord.map((student) => student.id)).toEqual([
      djae.id,
    ])

    const byAccentedWord = await findStudentsFromMcp({ schoolId }, { query: 'Saïd lina' })
    expect(Array.isArray(byAccentedWord) && byAccentedWord.map((student) => student.id)).toEqual([
      said.id,
    ])

    const withArchived = await findStudentsFromMcp(
      { schoolId },
      { query: 'noel', includeArchived: true }
    )
    expect(Array.isArray(withArchived) && withArchived.map((student) => student.id)).toEqual([
      archived.id,
    ])
  })

  it('finds families and namesakes regardless of accents', async () => {
    const [schoolId, otherSchoolId] = schoolIds
    const family = await raw.family.create({
      data: { schoolId, name: 'SAÏD DURAND', createdById: userId },
    })
    await raw.family.create({
      data: { schoolId: otherSchoolId, name: 'SAID DURAND', createdById: userId },
    })
    await raw.person.create({ data: { schoolId, name: 'Hélène', lastname: 'Lefèvre' } })

    expect(await familyGateway.searchByName(schoolId, 'said')).toEqual([
      { id: family.id, name: 'SAÏD DURAND' },
    ])
    const namesakes = await personGateway.searchByName(schoolId, 'helene', 'LEFEVRE')
    expect(namesakes.map((person) => person.lastname)).toEqual(['Lefèvre'])
  })
})
