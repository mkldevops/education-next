import type { z } from 'zod'
import { validateStudentBirthday } from '@/domain/student'
import { studentGateway } from '@/gateways/student-gateway'
import { updateStudentSchema } from './schemas'

type Input = z.infer<typeof updateStudentSchema>

export async function updateStudent(input: Input, studentGw = studentGateway) {
  const parsed = updateStudentSchema.safeParse(input)
  if (!parsed.success) return 'validationError' as const

  const student = await studentGw.findById(parsed.data.schoolId, parsed.data.id)
  if (!student) return 'notFound' as const

  if (parsed.data.birthday) {
    const birthdayCheck = validateStudentBirthday(parsed.data.birthday)
    if (birthdayCheck !== 'OK') return birthdayCheck
  }

  const { schoolId, id, name, lastname, ...studentData } = parsed.data
  const person = {
    ...(name !== undefined && { name }),
    ...(lastname !== undefined && { lastname }),
  }
  const updated = await studentGw.update(schoolId, id, {
    ...studentData,
    ...(Object.keys(person).length > 0 && { person: { update: person } }),
  })

  return updated
}
