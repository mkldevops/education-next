import { Breadcrumbs, buttonVariants, Card, cn, StatusBadge } from '@peaklab/ui'
import { HeartPulse, TriangleAlert, UtensilsCrossed } from 'lucide-react'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import { getSelectedPeriodId } from '@/features/dashboard/period'
import { Link } from '@/i18n/routing'
import { formatDateLong } from '@/lib/date'
import { formatCurrency } from '@/lib/decimal'
import { hasActiveSchoolStaffAccess, isActiveSchoolAdmin } from '@/lib/school-context'
import { getSchoolRegionalSettings } from '@/lib/school-regional-settings'
import { isMealsEnabled } from '@/use-cases/config/is-meals-enabled'
import { isPaymentsEnabled } from '@/use-cases/config/is-payments-enabled'
import { getFamilyBalance } from '@/use-cases/payments/family-balance'
import { listPayableEnrollmentChoices } from '@/use-cases/payments/payable-enrollment-choices'
import { SchoolSwitchPrompt } from '../../../_components/school-switch-prompt'
import { canOpenSchoolCashier, requireSchoolSession } from '../../../_lib/auth-helper'
import { loadSuggestedLevels } from '../../../_lib/class-options-loader'
import { deepLinkTitle } from '../../../_lib/page-metadata'
import { toPlanOption } from '../../../_lib/plan-options'
import { canSwitchSchool } from '../../../_lib/school-switch'
import { CreateEnrollmentDialog } from '../../enrollments/_components/create-enrollment-dialog'
import { RecordPaymentDialog } from '../../payments/_components/record-payment-dialog'
import { ArchiveStudentDialog } from '../_components/archive-student-dialog'
import { EditStudentDialog } from '../_components/edit-student-dialog'
import { ReinstateStudentButton } from '../_components/reinstate-student-button'
import { EnrollmentList } from './_components/enrollment-list'
import { FamilyPanel } from './_components/family-panel'
import { MealPanel } from './_components/meal-panel'
import { PaymentHistory } from './_components/payment-history'
import { deriveStudentDetail, getStudentDialogData, resolveStudent } from './_lib/student-detail'
import { getStudentPaymentHistory } from './_lib/student-payment-history'

type Props = {
  params: Promise<{ locale: string; id: string }>
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id, locale } = await params
  await requireSchoolSession()

  return deepLinkTitle(
    locale,
    await resolveStudent(id),
    (student) => `${student.person.name} ${student.person.lastname}`
  )
}

export default async function StudentDetailPage({ params }: Props) {
  await connection()
  const { locale, id } = await params
  setRequestLocale(locale)
  const t = await getTranslations('dashboard.pages.studentDetails')
  const tBreadcrumbs = await getTranslations('dashboard.breadcrumbs')

  const context = await requireSchoolSession()
  const resolution = await resolveStudent(id)

  if (resolution.status === 'notFound') notFound()
  if (resolution.status === 'otherSchool')
    return (
      <SchoolSwitchPrompt
        schoolId={resolution.school.id}
        schoolName={resolution.school.name}
        canSwitch={await canSwitchSchool()}
      />
    )

  const student = resolution.resource
  const isAdmin = isActiveSchoolAdmin(context)
  // Un enseignant à accès élargi gère l'élève sans en voir l'argent.
  const isStaff = await hasActiveSchoolStaffAccess(context)

  const paymentsEnabled = (isAdmin || !isStaff) && (await isPaymentsEnabled(student.schoolId))
  const { currency, timeZone } = await getSchoolRegionalSettings(student.schoolId)
  const mealsEnabled = isAdmin && (await isMealsEnabled(student.schoolId))

  const canOpenCashier = isStaff && (await canOpenSchoolCashier(context))

  const selectedPeriodId = isStaff ? await getSelectedPeriodId(student.schoolId) : null

  const [{ plans, classes }, suggestedLevels] = await Promise.all([
    getStudentDialogData(student.schoolId, isStaff, selectedPeriodId),
    isStaff
      ? loadSuggestedLevels(student.schoolId, [student.id], selectedPeriodId)
      : new Map<string, string>(),
  ])

  const isEnrolledInSelectedPeriod =
    selectedPeriodId !== null &&
    student.enrollments.some(
      (enrollment) =>
        (enrollment.status === 'PENDING' || enrollment.status === 'ACTIVE') &&
        enrollment.classAssignments.some(
          (assignment) => assignment.classPeriod.periodId === selectedPeriodId
        )
    )

  const {
    fullName,
    family,
    birthday,
    age,
    enrollments,
    totalDue,
    totalPaid,
    remaining,
    activeEnrollments,
    payableRemaining,
    languagesAtHome,
    departedAt,
  } = deriveStudentDetail(student, { currency, timeZone })
  // Seul le staff ouvre un élève archivé (`resolveStudent`) : sa fiche se lit, sa dette
  // s'encaisse, mais on ne l'édite ni ne l'inscrit avant de l'avoir réintégré.
  const isArchived = !student.isActive
  const archivedLabel = !isArchived
    ? null
    : departedAt
      ? t('archivedBadge', {
          month: new Intl.DateTimeFormat(locale, {
            month: 'long',
            year: 'numeric',
            timeZone: 'UTC',
          }).format(departedAt),
        })
      : t('archivedBadgeUndated')

  // L'encaissement s'ouvre sur place, ciblé sur la famille redevable de l'élève.
  const payingFamily = isAdmin && paymentsEnabled && payableRemaining > 0 ? family : null
  const studentHref = `/dashboard/students/${student.id}`

  const [payableEnrollments, familyBalance, paymentHistory] = await Promise.all([
    payingFamily ? listPayableEnrollmentChoices(context.schoolId, payingFamily.id) : [],
    payingFamily ? getFamilyBalance(context.schoolId, payingFamily.id) : null,
    // La cantine, le goûter et la garderie suivent le module repas, réservé à l'administration.
    paymentsEnabled
      ? getStudentPaymentHistory(context.schoolId, student.id, { includeServices: mealsEnabled })
      : null,
  ])
  const studentEnrollmentIds = new Set(student.enrollments.map((enrollment) => enrollment.id))
  const studentPayableEnrollments = payableEnrollments.filter((choice) =>
    studentEnrollmentIds.has(choice.enrollmentId)
  )

  const infoRows = [
    { label: t('birthplace'), value: student.birthplace },
    { label: t('email'), value: student.person.email },
    { label: t('address'), value: student.person.address },
    { label: t('languagesAtHome'), value: languagesAtHome },
    { label: t('previousSchool'), value: student.previousSchool },
    {
      label: t('snackAuthorization'),
      value: student.snackAuthorization ? t('yes') : t('no'),
    },
  ].filter((row): row is { label: string; value: string } => Boolean(row.value))

  // Les trois cartes monétaires ne survivent pas à la coupure : une école qui n'encaisse
  // pas ici n'annonce ni dû, ni payé, ni reste. Le compte d'inscriptions reste.
  const kpis = [
    { label: t('kpis.activeEnrollments'), value: String(activeEnrollments.length) },
    ...(paymentsEnabled
      ? [
          { label: t('kpis.totalDue'), value: formatCurrency(totalDue, locale, currency) },
          {
            label: t('kpis.totalPaid'),
            value: formatCurrency(totalPaid, locale, currency),
            tone: totalPaid > 0 ? 'emerald' : undefined,
          },
          {
            label: t('kpis.remaining'),
            value: formatCurrency(remaining, locale, currency),
            tone: remaining > 0 ? 'amber' : undefined,
          },
        ]
      : []),
  ]

  return (
    <div className="space-y-6">
      <Breadcrumbs
        items={[
          {
            label: tBreadcrumbs('dashboard'),
            href: '/dashboard',
            icon: 'home',
          },
          family
            ? {
                label: family.name,
                href: `/dashboard/families/${family.id}`,
              }
            : { label: tBreadcrumbs('students'), href: '/dashboard/students' },
          { label: fullName },
        ]}
      />

      <div className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-5 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-blue-100 text-xl font-semibold text-blue-900">
            {student.person.name.charAt(0)}
          </span>
          <div className="min-w-0">
            <h1
              className="wrap-break-word text-xl font-bold tracking-tight text-graphite sm:text-2xl"
              title={fullName}
            >
              {fullName}
            </h1>
            {archivedLabel && <StatusBadge status="gray" label={archivedLabel} className="mt-1" />}
            {(birthday || student.birthplace) && (
              <p className="mt-1 text-sm text-graphite-600">
                {birthday && age !== null && (
                  <>
                    {t('age', { age })}
                    <span className="mx-2 text-graphite-800">·</span>
                    {formatDateLong(birthday, locale)}
                  </>
                )}
                {student.birthplace && (
                  <>
                    {birthday && <span className="mx-2 text-graphite-800">·</span>}
                    {student.birthplace}
                  </>
                )}
              </p>
            )}
          </div>
        </div>
        {isStaff && (
          <div className="flex flex-wrap items-center gap-2 xl:max-w-md xl:justify-end">
            {payingFamily && (
              <RecordPaymentDialog
                families={[{ id: payingFamily.id, name: payingFamily.name }]}
                remainingAmount={familyBalance?.remainingBalance}
                enrollments={payableEnrollments}
                defaultEnrollmentId={
                  studentPayableEnrollments.length === 1
                    ? studentPayableEnrollments[0].enrollmentId
                    : undefined
                }
                currency={currency}
                canOpenCashier={canOpenCashier && payingFamily.isActive}
                redirectTo={studentHref}
                triggerLabel={t('pay')}
              />
            )}
            {canOpenCashier && family?.isActive && (
              <Link
                href={`/dashboard/cashier?familyId=${family.id}`}
                className={buttonVariants({ size: 'sm', variant: 'outline' })}
              >
                <UtensilsCrossed className="h-4 w-4" />
                {t('collectServices')}
              </Link>
            )}
            {!isArchived && (
              <EditStudentDialog
                student={{
                  id: student.id,
                  name: student.person.name,
                  lastname: student.person.lastname,
                  birthday: student.birthday,
                  birthplace: student.birthplace,
                  allergies: student.allergies,
                  healthNotes: student.healthNotes,
                  snackAuthorization: student.snackAuthorization,
                }}
              />
            )}
            {isAdmin &&
              (isArchived ? (
                <ReinstateStudentButton studentId={student.id} />
              ) : (
                <ArchiveStudentDialog studentId={student.id} studentName={fullName} />
              ))}
          </div>
        )}
      </div>

      {(student.allergies || student.healthNotes) && (
        <div className="grid gap-3 md:grid-cols-2">
          {student.allergies && (
            <div className="flex gap-3 rounded border border-red-200 bg-red-50 p-4">
              <TriangleAlert className="h-5 w-5 shrink-0 text-red-500" />
              <div className="min-w-0">
                <p className="text-sm font-medium text-red-900">{t('allergies')}</p>
                <p className="mt-0.5 text-sm text-red-800">{student.allergies}</p>
              </div>
            </div>
          )}
          {student.healthNotes && (
            <div className="flex gap-3 rounded border border-amber-200 bg-amber-50 p-4">
              <HeartPulse className="h-5 w-5 shrink-0 text-amber-500" />
              <div className="min-w-0">
                <p className="text-sm font-medium text-amber-900">{t('healthNotes')}</p>
                <p className="mt-0.5 text-sm text-amber-800">{student.healthNotes}</p>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((kpi) => (
          <Card
            key={kpi.label}
            className={cn('p-4 sm:p-5', kpi.tone === 'amber' && 'border-amber-200 bg-amber-50')}
          >
            <p className="text-xs font-medium uppercase tracking-wide text-graphite-600">
              {kpi.label}
            </p>
            <p
              className={`mt-1 text-xl font-semibold tabular-nums ${
                kpi.tone === 'amber'
                  ? 'text-amber-600'
                  : kpi.tone === 'emerald'
                    ? 'text-emerald-600'
                    : 'text-graphite'
              }`}
            >
              {kpi.value}
            </p>
          </Card>
        ))}
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-3">
        <div className="min-w-0 space-y-6 xl:col-span-2">
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-graphite">{t('enrollments')}</h2>
              {/* Une inscription en cours par élève et par période : proposer un second bouton de
                création n'ouvrirait qu'un formulaire refusé par `createEnrollment`. */}
              {isStaff && !isArchived && !isEnrolledInSelectedPeriod && (
                <CreateEnrollmentDialog
                  students={[
                    {
                      id: student.id,
                      name: fullName,
                      suggestedLevelId: suggestedLevels.get(student.id) ?? null,
                    },
                  ]}
                  plans={(isAdmin ? plans : []).map(toPlanOption)}
                  classes={classes}
                  paymentsEnabled={paymentsEnabled}
                  currency={currency}
                  defaultStudentId={student.id}
                  redirectTo={studentHref}
                  triggerSize="sm"
                />
              )}
            </div>
            <EnrollmentList
              enrollments={enrollments}
              currency={currency}
              locale={locale}
              paymentsEnabled={paymentsEnabled}
            />
          </section>

          {paymentHistory && (
            <PaymentHistory
              history={paymentHistory}
              locale={locale}
              currency={currency}
              timeZone={timeZone}
            />
          )}

          {mealsEnabled && (
            <MealPanel
              schoolId={student.schoolId}
              owner={{ studentId: student.id }}
              locale={locale}
              selectedPeriodId={selectedPeriodId}
            />
          )}
        </div>

        <aside className="min-w-0 space-y-4">
          <FamilyPanel family={family} />

          {infoRows.length > 0 && (
            <Card className="p-4">
              <h2 className="text-xs font-medium uppercase tracking-wide text-graphite-600">
                {t('information')}
              </h2>
              <dl className="mt-3 space-y-3">
                {infoRows.map((row) => (
                  <div key={row.label}>
                    <dt className="text-xs text-graphite-600">{row.label}</dt>
                    <dd className="mt-0.5 wrap-break-word text-sm text-graphite">{row.value}</dd>
                  </div>
                ))}
              </dl>
            </Card>
          )}
        </aside>
      </div>
    </div>
  )
}
