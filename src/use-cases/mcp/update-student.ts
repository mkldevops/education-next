import type { z } from 'zod'
import { updateStudent } from '@/use-cases/students/update-student'
import { mcpUpdateStudentSchema } from './schemas'

type Input = z.infer<typeof mcpUpdateStudentSchema>

/**
 * Adaptateur MCP de `updateStudent`, borné au prénom et au nom : seuls les champs fournis
 * changent, les autres données de l'élève restent telles quelles.
 */
export async function updateStudentFromMcp(
  scope: { schoolId: string },
  input: Input,
  update = updateStudent
) {
  const parsed = mcpUpdateStudentSchema.safeParse(input)
  if (!parsed.success) return 'validationError' as const

  const result = await update({ ...parsed.data, schoolId: scope.schoolId })
  if (typeof result === 'string') return result

  const { id: _id, ...changed } = parsed.data
  return { id: result.id, ...changed }
}
