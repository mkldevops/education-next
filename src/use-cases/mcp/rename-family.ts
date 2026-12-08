import type { z } from 'zod'
import { updateFamily } from '@/use-cases/families/update-family'
import { mcpRenameFamilySchema } from './schemas'

type Input = z.infer<typeof mcpRenameFamilySchema>

/** Adaptateur MCP de `updateFamily`, borné au nom : contacts et langues restent intacts. */
export async function renameFamilyFromMcp(
  scope: { schoolId: string },
  input: Input,
  update = updateFamily
) {
  const parsed = mcpRenameFamilySchema.safeParse(input)
  if (!parsed.success) return 'validationError' as const

  const result = await update({ ...parsed.data, schoolId: scope.schoolId })
  if (typeof result === 'string') return result

  return { id: result.id, name: result.name }
}
