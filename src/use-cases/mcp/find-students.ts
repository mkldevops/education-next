import type { z } from 'zod'
import { startMonthFromDate } from '@/domain/payment-schedule'
import { mcpReadGateway } from '@/gateways/mcp-read-gateway'
import { MCP_STUDENT_SEARCH_DEFAULT, mcpFindStudentsSchema } from './schemas'

type Input = z.infer<typeof mcpFindStudentsSchema>

type ArchivedRow = Awaited<ReturnType<typeof mcpReadGateway.findArchivedStudents>>[number]

function toArchivedStudent(row: ArchivedRow) {
  return {
    id: row.id,
    personId: row.person.id,
    name: row.person.name,
    lastname: row.person.lastname,
    archived: true,
    leftAt: row.leftAt ? row.leftAt.toISOString().slice(0, 10) : null,
    // Élève importé sans inscription : seule trace de sa classe.
    formerClassLabel: row.formerClassLabel,
    families: row.person.families.map((link) => link.family),
    enrollments: row.enrollments.map((enrollment) => {
      const last = enrollment.classAssignments[0]?.classPeriod ?? null
      return {
        id: enrollment.id,
        status: enrollment.status,
        endMonth: startMonthFromDate(enrollment.endMonth),
        plan: enrollment.plan,
        classes: last ? [{ id: last.id, name: last.name }] : [],
        period: last?.period ?? null,
      }
    }),
  }
}

/**
 * Désigne un élève par son nom pour les autres outils : chaque mot doit se retrouver dans
 * le prénom ou le nom. Rend ses familles et ses inscriptions ouvertes, avec leur classe.
 *
 * `includeArchived` ajoute les élèves partis (`archived: true`) : date de départ et
 * inscriptions que le départ a clôturées, avec leur dernière classe et sa période — de quoi
 * les réintégrer. Aucun montant : l'outil reste exposé quand les paiements sont coupés.
 */
export async function findStudentsFromMcp(
  scope: { schoolId: string },
  input: Input,
  readGw = mcpReadGateway
) {
  const parsed = mcpFindStudentsSchema.safeParse(input)
  if (!parsed.success) return 'validationError' as const
  const { query, limit = MCP_STUDENT_SEARCH_DEFAULT, includeArchived = false } = parsed.data

  const [rows, archivedRows] = await Promise.all([
    readGw.findStudents(scope.schoolId, query, limit),
    includeArchived ? readGw.findArchivedStudents(scope.schoolId, query, limit) : [],
  ])

  const students = rows.map((row) => ({
    id: row.id,
    personId: row.person.id,
    name: row.person.name,
    lastname: row.person.lastname,
    archived: false,
    families: row.person.families.map((link) => link.family),
    enrollments: row.enrollments.map((enrollment) => ({
      id: enrollment.id,
      status: enrollment.status,
      plan: enrollment.plan,
      classes: enrollment.classAssignments.map((assignment) => assignment.classPeriod),
    })),
  }))

  return [...students, ...archivedRows.map(toArchivedStudent)]
}
