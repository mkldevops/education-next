import { OPEN_ENROLLMENT_STATUSES } from '@/domain/enrollment'
import { matchesPersonName, searchWords } from '@/domain/name-search'
import type { EventStatus } from '@/generated/prisma/client'
import { db, dbArchived } from '@/lib/db'
import { UNPRICED_PLAN_NAME } from '@/lib/payment-config'

/**
 * Projections publiées par les outils de lecture MCP, et seule frontière de ces lectures.
 *
 * Les gateways du dashboard lisent la ligne entière : une colonne ajoutée à `Teacher` y
 * entrerait sans qu'aucune relecture du MCP soit déclenchée, et partirait dans le contexte
 * du fournisseur de modèle. La surface exposée est donc décrite ici, `select` par outil,
 * plutôt que héritée d'une lecture écrite pour un écran.
 *
 * `email` et `phone` n'y figurent pas : un agent qui résout une fiche papier a besoin de
 * l'identité d'un enseignant, jamais de ses coordonnées.
 */
const teacherIdentity = { id: true, firstName: true, lastName: true } as const

const namedRef = { id: true, name: true } as const

// Aucune image : la route média sert une clé d'objet sans regarder visibilité ni statut,
// si bien qu'une `storageKey` publiée ouvrirait l'affiche d'un brouillon à quiconque la lit.
const eventSummary = {
  id: true,
  slug: true,
  title: true,
  category: true,
  visibility: true,
  status: true,
  allDay: true,
  startAt: true,
  endAt: true,
  location: true,
} as const

export type McpEventFilter = {
  from?: Date
  before?: Date
  status?: EventStatus
  take: number
}

export type McpAttendanceFilter = {
  periodId: string
  classPeriodId?: string
  from: Date
  before: Date
}

type NamedStudent = { id: string; person: { name: string; lastname: string } }

/**
 * Identifiants des élèves dont chaque mot de la recherche figure dans le prénom ou le nom,
 * accents et casse ignorés. Postgres ne sait pas ignorer les accents sans extension : les noms
 * de l'école sont lus puis filtrés ici, dans l'ordre alphabétique, au plus `take`.
 */
function matchingStudentIds(rows: readonly NamedStudent[], query: string, take: number) {
  const words = searchWords(query)
  if (words.length === 0) return []
  return rows
    .filter((row) => matchesPersonName(words, row.person))
    .slice(0, take)
    .map((row) => row.id)
}

const studentNameSelect = {
  id: true,
  person: { select: { name: true, lastname: true } },
} as const

const studentNameOrder = [{ person: { lastname: 'asc' } }, { person: { name: 'asc' } }] as const

function attendanceClassScope({ periodId, classPeriodId }: McpAttendanceFilter) {
  return { isActive: true, periodId, ...(classPeriodId ? { id: classPeriodId } : {}) }
}

export const mcpReadGateway = {
  // `School` n'est pas couvert par le soft-delete de `src/lib/db.ts` : le filtre est explicite.
  describeSchool: (schoolId: string) =>
    db.school.findFirst({
      where: { id: schoolId, isActive: true },
      select: { id: true, name: true, slug: true },
    }),

  listLevels: async (schoolId: string) => {
    const levels = await db.level.findMany({
      where: { schoolId, isActive: true },
      // Les arêtes ne portent pas de filtre `isActive` : désactiver un niveau retire celles
      // qui le visent (`levelGateway.deactivate`), donc chaque cible publiée est active.
      select: { id: true, name: true, nextLevels: { select: { nextLevel: { select: namedRef } } } },
      orderBy: { name: 'asc' },
    })
    return levels.map(({ nextLevels, ...level }) => ({
      ...level,
      nextLevels: nextLevels.map(({ nextLevel }) => nextLevel),
    }))
  },

  listPeriods: (schoolId: string) =>
    db.period.findMany({
      where: { schoolId, isActive: true },
      select: { id: true, name: true, startAt: true, endAt: true },
      orderBy: { startAt: 'desc' },
    }),

  listClassPeriods: (schoolId: string) =>
    db.classPeriod.findMany({
      where: { schoolId, isActive: true },
      select: {
        id: true,
        name: true,
        capacity: true,
        // Même raison qu'au-dessus pour `level` et `period`, et même invariant tenu à
        // l'écriture : une désactivation est refusée tant qu'une classe les référence
        // (`levelInUse`, `periodInUse`).
        level: { select: namedRef },
        period: { select: namedRef },
        // La relation to-many, elle, filtre : l'extension soft-delete de `src/lib/db.ts`
        // ne couvre que la racine de la requête, et un enseignant désactivé garde sa ligne
        // `ClassPeriodTeacher`.
        teachers: {
          where: { teacher: { isActive: true } },
          select: { teacher: { select: teacherIdentity } },
        },
      },
      orderBy: { name: 'asc' },
    }),

  // La formule réservée « sans tarif » (FR-019) n'est jamais catalogable : un agent MCP
  // ne doit jamais pouvoir la proposer ni la sélectionner par nom.
  listPlans: (schoolId: string) =>
    db.plan.findMany({
      where: { schoolId, isActive: true, name: { not: UNPRICED_PLAN_NAME } },
      select: { id: true, name: true, amount: true, pricing: true, paymentSchedule: true },
      orderBy: { name: 'asc' },
    }),

  listTeachers: (schoolId: string) =>
    db.teacher.findMany({
      where: { schoolId, isActive: true },
      select: teacherIdentity,
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    }),

  findTeacher: (schoolId: string, id: string) =>
    db.teacher.findFirst({ where: { id, schoolId, isActive: true }, select: teacherIdentity }),

  listEvents: (schoolId: string, filter: McpEventFilter) =>
    db.event.findMany({
      where: {
        schoolId,
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.from || filter.before
          ? {
              startAt: {
                ...(filter.from ? { gte: filter.from } : {}),
                ...(filter.before ? { lt: filter.before } : {}),
              },
            }
          : {}),
      },
      select: eventSummary,
      orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
      take: filter.take,
    }),

  getEvent: (schoolId: string, id: string) =>
    db.event.findUnique({
      where: { id_schoolId: { id, schoolId } },
      select: { ...eventSummary, summary: true, description: true, announceDaysBefore: true },
    }),

  listClassScheduleSlots: (schoolId: string, periodId: string) =>
    db.classScheduleSlot.findMany({
      where: { schoolId, classPeriod: { periodId, isActive: true } },
      select: {
        id: true,
        weekday: true,
        startTime: true,
        endTime: true,
        description: true,
        classPeriod: { select: namedRef },
        teachers: {
          where: { teacher: { isActive: true } },
          select: { teacher: { select: teacherIdentity } },
        },
      },
      orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
    }),

  findPeriod: (schoolId: string, id: string) =>
    db.period.findFirst({ where: { id, schoolId, isActive: true }, select: { id: true } }),

  // Même périmètre que `/dashboard/attendance` : classes actives de la période, sans
  // présences ni élèves — l'état d'un appel suffit à savoir lequel relancer.
  listAttendanceSlots: (schoolId: string, filter: McpAttendanceFilter) =>
    db.classScheduleSlot.findMany({
      where: { schoolId, classPeriod: attendanceClassScope(filter) },
      select: {
        id: true,
        classPeriodId: true,
        weekday: true,
        startTime: true,
        endTime: true,
        classPeriod: { select: namedRef },
      },
      orderBy: [{ startTime: 'asc' }, { classPeriod: { name: 'asc' } }],
    }),

  listAttendanceSessions: (schoolId: string, filter: McpAttendanceFilter) =>
    db.attendanceSession.findMany({
      where: {
        schoolId,
        classPeriod: attendanceClassScope(filter),
        occurredOn: { gte: filter.from, lt: filter.before },
      },
      select: {
        id: true,
        classPeriodId: true,
        occurrenceKey: true,
        occurredOn: true,
        status: true,
        validatedAt: true,
        classPeriod: { select: namedRef },
      },
      orderBy: [{ occurredOn: 'asc' }, { classPeriod: { name: 'asc' } }],
    }),

  listAttendanceClosures: (schoolId: string, from: Date, before: Date) =>
    db.event.findMany({
      where: {
        schoolId,
        isActive: true,
        status: 'PUBLISHED',
        category: 'CLOSURE',
        startAt: { lt: before },
        OR: [{ endAt: null }, { endAt: { gte: from } }],
      },
      select: { status: true, category: true, startAt: true, endAt: true },
    }),

  // Identité, famille et inscription ouverte : de quoi désigner un élève dans un autre outil,
  // sans date de naissance, santé ni coordonnées.
  findStudents: async (schoolId: string, query: string, take: number) => {
    const names = await db.student.findMany({
      where: { schoolId },
      select: studentNameSelect,
      orderBy: [...studentNameOrder],
    })
    const ids = matchingStudentIds(names, query, take)
    if (ids.length === 0) return []
    return db.student.findMany({
      where: { schoolId, id: { in: ids } },
      select: {
        id: true,
        person: {
          select: {
            id: true,
            name: true,
            lastname: true,
            families: {
              where: { family: { isActive: true } },
              select: { family: { select: namedRef } },
            },
          },
        },
        enrollments: {
          where: { isActive: true, status: { in: [...OPEN_ENROLLMENT_STATUSES] } },
          select: {
            id: true,
            status: true,
            plan: { select: namedRef },
            classAssignments: {
              where: { endAt: null },
              select: { classPeriod: { select: namedRef } },
            },
          },
        },
      },
      orderBy: [...studentNameOrder],
    })
  },

  // Élèves archivés (départ) : `dbArchived` ne lève que le soft-delete, la garde tenant relit
  // toujours le `schoolId` racine. Même projection que `findStudents`, plus la date de départ
  // et les inscriptions que le départ a clôturées — sans aucun montant : l'outil reste exposé
  // quand les paiements sont coupés.
  findArchivedStudents: async (schoolId: string, query: string, take: number) => {
    const names = await dbArchived.student.findMany({
      where: { schoolId, isActive: false },
      select: studentNameSelect,
      orderBy: [...studentNameOrder],
    })
    const ids = matchingStudentIds(names, query, take)
    if (ids.length === 0) return []
    return dbArchived.student.findMany({
      where: { schoolId, isActive: false, id: { in: ids } },
      select: {
        id: true,
        leftAt: true,
        formerClassLabel: true,
        person: {
          select: {
            id: true,
            name: true,
            lastname: true,
            families: {
              where: { family: { isActive: true } },
              select: { family: { select: namedRef } },
            },
          },
        },
        enrollments: {
          where: { isActive: true },
          orderBy: { createdAt: 'desc' },
          take: 3,
          select: {
            id: true,
            status: true,
            endMonth: true,
            plan: { select: namedRef },
            classAssignments: {
              orderBy: { startAt: 'desc' },
              take: 1,
              select: {
                classPeriod: { select: { ...namedRef, period: { select: namedRef } } },
              },
            },
          },
        },
      },
      orderBy: [...studentNameOrder],
    })
  },

  // Élèves archivés désignés par leur identifiant, avec ce que le départ a pu arrêter (repas,
  // garderie). Un identifiant actif ou d'une autre école ne rend rien.
  findArchivedStudentsByIds: (schoolId: string, ids: string[]) =>
    dbArchived.student.findMany({
      where: { schoolId, id: { in: ids }, isActive: false },
      select: {
        id: true,
        leftAt: true,
        person: { select: { name: true, lastname: true } },
        childcareSubscriptions: { select: { endMonth: true } },
        mealAccounts: { select: { id: true }, take: 1 },
      },
    }),

  // Élèves actifs désignés par leur identifiant : un identifiant archivé ou d'une autre école
  // ne rend rien.
  findStudentIdentities: (schoolId: string, ids: string[]) =>
    db.student.findMany({
      where: { schoolId, id: { in: ids } },
      select: { id: true, person: { select: { name: true, lastname: true } } },
    }),

  // Affectations de classe d'inscriptions actives : de quoi dire dans quelle classe un élève
  // figurait un jour donné (`attendanceRosterWindow`), la règle de la liste d'appel.
  listRosterAssignments: (schoolId: string, studentIds: string[], classPeriodId?: string) =>
    db.classAssignment.findMany({
      where: {
        schoolId,
        ...(classPeriodId ? { classPeriodId } : {}),
        enrollment: { status: 'ACTIVE', studentId: { in: studentIds } },
      },
      select: {
        startAt: true,
        endAt: true,
        classPeriod: { select: namedRef },
        enrollment: { select: { studentId: true } },
      },
    }),

  // Appels de ces classes à ces jours, avec les seules présences des élèves demandés.
  listAttendanceSessionsOn: (
    schoolId: string,
    classPeriodIds: string[],
    days: Date[],
    studentIds: string[]
  ) =>
    db.attendanceSession.findMany({
      where: { schoolId, classPeriodId: { in: classPeriodIds }, occurredOn: { in: days } },
      select: {
        id: true,
        classPeriodId: true,
        occurredOn: true,
        status: true,
        entries: {
          where: { studentId: { in: studentIds } },
          select: { studentId: true, status: true, lateMinutes: true },
        },
      },
      orderBy: [{ occurredOn: 'asc' }, { createdAt: 'asc' }],
    }),

  // Annuaire des familles : nom, enfants et leur classe, sans aucune coordonnée.
  listFamilies: async (
    schoolId: string,
    { skip, take, familyIds }: { skip: number; take: number; familyIds?: string[] }
  ) => {
    const where = { schoolId, ...(familyIds ? { id: { in: familyIds } } : {}) }
    const [total, rows] = await Promise.all([
      db.family.count({ where }),
      db.family.findMany({
        where,
        select: {
          id: true,
          name: true,
          persons: {
            where: { person: { student: { isNot: null } } },
            select: {
              person: {
                select: {
                  name: true,
                  lastname: true,
                  student: {
                    select: {
                      id: true,
                      enrollments: {
                        where: { status: { in: [...OPEN_ENROLLMENT_STATUSES] } },
                        select: {
                          status: true,
                          classAssignments: {
                            where: { endAt: null },
                            select: { classPeriod: { select: namedRef } },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take,
      }),
    ])
    return { total, rows }
  },

  // Échéancier d'une inscription : formule, mois de départ et rentrée de la dernière classe.
  listEnrollmentSchedules: (schoolId: string, enrollmentIds: string[]) =>
    db.enrollment.findMany({
      where: { schoolId, id: { in: enrollmentIds } },
      select: {
        id: true,
        totalAmount: true,
        startMonth: true,
        endMonth: true,
        firstInstallmentAmount: true,
        plan: { select: { paymentSchedule: true } },
        classAssignments: {
          orderBy: { startAt: 'desc' },
          take: 1,
          select: { classPeriod: { select: { period: { select: { startAt: true } } } } },
        },
      },
    }),

  // `online` plutôt que l'identifiant de transaction : l'agent a besoin de savoir qu'un
  // paiement Stripe ne s'annule pas ici, pas de la référence du prestataire.
  listFamilyPayments: (schoolId: string, familyId: string, take: number) =>
    db.payment.findMany({
      where: { schoolId, familyId },
      select: {
        id: true,
        amount: true,
        method: true,
        reference: true,
        paidAt: true,
        cashedAt: true,
        paymentTransactionId: true,
        enrollment: {
          select: {
            id: true,
            student: { select: { person: { select: { name: true, lastname: true } } } },
          },
        },
      },
      orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
      take,
    }),
}
