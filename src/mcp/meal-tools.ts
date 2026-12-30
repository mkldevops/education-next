import { z } from 'zod'
import type { DraftScope } from '@/use-cases/mcp/draft-scope'
import { cashDaySchema, getCashDayFromMcp } from '@/use-cases/mcp/get-cash-day'
import {
  familyReceiptsSchema,
  getMealSettingsFromMcp,
  getStaffMealsFromMcp,
  getStudentMealsFromMcp,
  listFamilyReceiptsFromMcp,
  listMealDebtorsFromMcp,
  listStaffMealSubscriptionsFromMcp,
  mealDebtorsSchema,
  staffMealSubscriptionsSchema,
  staffMealsSchema,
  studentMealsSchema,
} from '@/use-cases/mcp/meal-reads'
import { changeMealSchedule } from '@/use-cases/meals/change-meal-schedule'
import { recordMealOpening } from '@/use-cases/meals/record-meal-opening'
import { removeMealPrice } from '@/use-cases/meals/remove-meal-price'
import {
  changeMealScheduleSchema,
  recordMealOpeningSchema,
  removeMealPriceSchema,
  setMealPriceSchema,
  setMealServiceSettingSchema,
  stopMealSchema,
  subscribeMealSchema,
  toggleMealAbsenceSchema,
} from '@/use-cases/meals/schemas'
import { setMealPrice } from '@/use-cases/meals/set-meal-price'
import { setMealServiceSetting } from '@/use-cases/meals/set-meal-service-setting'
import { stopMeal } from '@/use-cases/meals/stop-meal'
import { subscribeMeal } from '@/use-cases/meals/subscribe-meal'
import { toggleMealAbsence } from '@/use-cases/meals/toggle-meal-absence'
import { cancelReceipt } from '@/use-cases/receipts/cancel-receipt'
import { recordReceipt } from '@/use-cases/receipts/record-receipt'
import { cancelReceiptSchema, recordReceiptSchema } from '@/use-cases/receipts/schemas'
import { overwrite, read, tool, write } from './catalog-tool'
import type { SchoolTool } from './school-tools'

/** Les outils d'un compte existant servent un élève ou le personnel, comme sur le tableau de bord. */
const OWNER =
  'Exactement un titulaire : studentId (find_students) ou teacherId (list_teachers, personnel) ; les deux ou aucun : validationError.'

/** Published even when meals are off: existing use cases enforce the live feature gate. */
export function listMealTools(scope: DraftScope): SchoolTool[] {
  const school = { schoolId: scope.schoolId }
  const actor = { ...school, recordedById: scope.userId }
  return [
    tool(
      'get_meal_settings',
      'Configuration des repas',
      'Services CANTEEN et SNACK, jours autorisés ISO (1 lundi … 7 dimanche) et tarifs datés. Refus mealsDisabled.',
      z.object({}),
      read,
      () => getMealSettingsFromMcp(scope)
    ),
    tool(
      'get_student_meals',
      'Fiche repas d’un élève',
      'Comptes, segments, prix du jour, reprise, couverture et calendrier paid/due/unpaid/absent/closed. studentId vient de find_students. from/to inclus, 93 jours maximum ; défaut : 31 jours depuis le début du mois courant. coverage.paidThrough est expectedPaidThrough pour record_receipt. Refus mealsDisabled, notFound, invalidDateRange, rangeTooLong.',
      studentMealsSchema,
      read,
      (args) => getStudentMealsFromMcp(scope, args)
    ),
    tool(
      'get_staff_meals',
      'Fiche repas d’un membre du personnel',
      'Même forme que get_student_meals pour teacherId de list_teachers (le personnel est enregistré comme enseignant) : comptes, segments (weekdays, startOn, endOn), prix du jour, reprise, couverture paidThrough/dueAmount et calendrier. mealExempt : exempté, rien n’est dû. from/to inclus, 93 jours maximum ; défaut : 31 jours depuis le début du mois courant. Refus mealsDisabled, notFound (inconnu, autre école ou désactivé), invalidDateRange, rangeTooLong.',
      staffMealsSchema,
      read,
      (args) => getStaffMealsFromMcp(scope, args)
    ),
    tool(
      'list_staff_meal_subscriptions',
      'Repas du personnel de l’école',
      'Tout le personnel actif en un appel, avec mealExempt et ses comptes repas : segment qui sert date (défaut : aujourd’hui) ou à défaut le prochain, tous les segments, paidThrough, dueDays et dueAmount (0 si exempté). accounts vide : aucun abonnement. service CANTEEN ou SNACK filtre les comptes. Refus mealsDisabled.',
      staffMealSubscriptionsSchema,
      read,
      (args) => listStaffMealSubscriptionsFromMcp(scope, args)
    ),
    tool(
      'list_meal_debtors',
      'Élèves en retard de cantine ou de goûter',
      'Tous les élèves actifs à relancer en un appel, comme l’écran « impayés » de la caisse : jours servis non payés (dueDays, dueAmount) ou au plus 2 jours payés restants (coveredLeft). Chaque ligne : studentId, name, familyId, phone, service, paidThrough. Tri par montant dû décroissant. service CANTEEN ou SNACK filtre. Pour « qui n’est pas à jour en cantine/goûter », appeler cet outil plutôt que get_student_meals élève par élève. Refus mealsDisabled.',
      mealDebtorsSchema,
      read,
      (args) => listMealDebtorsFromMcp(scope, args)
    ),
    tool(
      'list_family_receipts',
      'Reçus d’une famille',
      'Derniers reçus numérotés, lignes cantine/goûter et garderie (chargeId), annulations incluses, triés par jour de versement (un reçu antidaté n’est pas en tête) ; limit 50 par défaut, 100 maximum, hasMore signale une liste tronquée. familyId vient de find_students ou get_family_payments. Refus mealsDisabled, notFound.',
      familyReceiptsSchema,
      read,
      (args) => listFamilyReceiptsFromMcp(scope, args)
    ),
    tool(
      'get_cash_day',
      'Caisse d’un jour',
      'Journal de caisse d’un jour local de l’école (day YYYY-MM-DD, défaut aujourd’hui), comme l’écran « caisse du jour » : reçus émis (numéro, payeur, total, mode, heure), reçus annulés ce jour-là, totaux issued/cancelled/net par mode (byMethod) et par poste (byLine : CANTEEN, SNACK, CHILDCARE, TUITION). unreceiptedTuition : paiements d’écolage sans reçu du jour, inclus dans les totaux seulement si includedInTotals. Le jour est celui de la saisie, pas la date de versement : un paiement antidaté apparaît le jour où il a été saisi. Pour « qu’ai-je encaissé tel jour », un appel par jour plutôt que list_family_receipts famille par famille. Refus validationError, futureDay.',
      cashDaySchema,
      read,
      (args) => getCashDayFromMcp(scope, args)
    ),
    tool(
      'set_meal_service_setting',
      'Configurer un service repas',
      'Active ou désactive CANTEEN/SNACK et remplace allowedWeekdays (ISO 1–7, non vides, sans doublon). Consulter get_meal_settings avant modification. Refus mealsDisabled, invalidWeekdays.',
      setMealServiceSettingSchema.omit({ schoolId: true }),
      overwrite,
      (args) => setMealServiceSetting({ ...args, ...school })
    ),
    tool(
      'set_meal_price',
      'Définir un tarif repas',
      'Prix journalier amount dans la devise de l’école, effectif à effectiveFrom YYYY-MM-DD. Même date : remplace le montant. Seul le premier tarif peut commencer dans le passé. Refus mealsDisabled, backdated, validationError.',
      setMealPriceSchema.omit({ schoolId: true }),
      overwrite,
      (args) => setMealPrice({ ...args, ...school })
    ),
    tool(
      'remove_meal_price',
      'Retirer un tarif futur',
      'Supprime le tarif id de get_meal_settings seulement avant sa prise d’effet. Refus mealsDisabled, notFound, alreadyEffective.',
      removeMealPriceSchema.omit({ schoolId: true }),
      { ...write, destructiveHint: true },
      (args) => removeMealPrice({ ...args, ...school })
    ),
    tool(
      'subscribe_meal',
      'Inscrire aux repas',
      'Ouvre un segment pour studentId, service, periodId de list_periods, weekdays ISO et startOn dans la période, passé inclus. Refus mealsDisabled, serviceDisabled, invalidWeekdays, outsidePeriod, alreadySubscribed, notFound.',
      subscribeMealSchema.omit({ schoolId: true, teacherId: true }).required({ studentId: true }),
      write,
      (args) => subscribeMeal({ ...args, ...school })
    ),
    tool(
      'subscribe_staff_meal',
      'Inscrire un enseignant à la cantine',
      'Ouvre un segment pour teacherId de list_teachers (le personnel est enregistré comme enseignant), service, periodId de list_periods, weekdays ISO et startOn dans la période. Facturé au tarif élève sauf exemption. Refus mealsDisabled, serviceDisabled, invalidWeekdays, outsidePeriod, alreadySubscribed, notFound.',
      subscribeMealSchema.omit({ schoolId: true, studentId: true }).required({ teacherId: true }),
      write,
      (args) => subscribeMeal({ ...args, ...school })
    ),
    tool(
      'change_meal_schedule',
      'Changer les jours de repas',
      `Remplace le rythme weekdays à effectiveFrom, aujourd’hui ou après dans le fuseau de l’école. ${OWNER} Relire get_student_meals ou get_staff_meals. Refus mealsDisabled, validationError, backdated, notSubscribed, invalidWeekdays.`,
      changeMealScheduleSchema.omit({ schoolId: true }),
      { ...write, destructiveHint: true },
      (args) => changeMealSchedule({ ...args, ...school })
    ),
    tool(
      'stop_meal',
      'Arrêter les repas',
      `Arrête le service à effectiveFrom, aujourd’hui ou après ; ferme ou retire les segments futurs. ${OWNER} Refus mealsDisabled, validationError, backdated, notSubscribed.`,
      stopMealSchema.omit({ schoolId: true }),
      { ...write, destructiveHint: true },
      (args) => stopMeal({ ...args, ...school })
    ),
    tool(
      'record_meal_opening',
      'Reprendre un solde repas historique',
      `Enregistre le déjà payé jusqu’à paidThrough avec reason obligatoire, en jours servis connus (segments et fermetures publiées). Remplace la reprise existante. Ne crée aucun reçu ni encaissement historique. ${OWNER} Refus mealsDisabled, validationError, notSubscribed.`,
      recordMealOpeningSchema.omit({ schoolId: true, recordedById: true }),
      overwrite,
      (args) => recordMealOpening({ ...args, ...actor })
    ),
    tool(
      'toggle_meal_absence',
      'Saisir une absence repas',
      `Pose absent=true ou retire absent=false pour day YYYY-MM-DD sur un jour prévu ouvert, passé ou futur. La couverture se recalcule. Idempotent. ${OWNER} Refus mealsDisabled, validationError, notSubscribed, notServed.`,
      toggleMealAbsenceSchema.omit({ schoolId: true, recordedById: true }),
      overwrite,
      (args) => toggleMealAbsence({ ...args, ...actor })
    ),
    tool(
      'record_receipt',
      'Encaisser un reçu de caisse',
      'Crée un reçu réel, daté d’aujourd’hui au tarif du jour. paidAt YYYY-MM-DD, seulement si l’utilisateur dit que l’argent a été versé un jour passé : c’est le jour du versement, jamais la période payée (« la cantine de novembre » réglée aujourd’hui : omettre). Le reçu porte ce jour et le tarif repas de ce jour, pour toutes ses lignes ; il reste dans la caisse du jour de saisie (get_cash_day) et prend le numéro suivant. Avant un reçu antidaté, vérifier dans list_family_receipts et la reprise (opening) de get_student_meals que ce versement n’est pas déjà compté. meals contient studentId, service, amount et expectedPaidThrough (coverage.paidThrough relu dans get_student_meals, null si aucun). tuition=0 pour un reçu repas seul ; tuition est réparti sur les inscriptions de la famille, ou porté en entier sur tuitionEnrollmentId (inscription payable de la famille, refus enrollmentNotPayable) ; aucune recette repas ne doit passer par record_payment. childcare contient chargeId (get_student_childcare) et amount au plus remaining, paiement partiel permis ; familyId est alors debtorFamilyId. meals=[] et tuition=0 pour un reçu garderie seul. method CASH/MOBILE_MONEY/TRANSFER/CHECK. Conserver le même UUID idempotencyKey et contenu lors d’une reprise après coupure : même reçu ; contenu différent : idempotencyConflict. Relire après staleState. Reprise d’un cahier papier sans reçu : record_meal_opening ou record_childcare_opening. Refus mealsDisabled, futureDay (paidAt après aujourd’hui), paymentsDisabled (écolage seulement), notInFamily, notSubscribed, noPrice (aucun tarif au jour du versement), overpayment, childcareOverpayment, staleState.',
      z.object(recordReceiptSchema.shape).omit({ schoolId: true, recordedById: true }),
      { ...write, idempotentHint: true },
      (args) => recordReceipt({ ...args, ...actor })
    ),
    tool(
      'cancel_receipt',
      'Annuler un reçu de caisse',
      'Annule receiptId de list_family_receipts, avec reason obligatoire : retire ses lignes repas du grand livre et annule son écolage. Conserve le reçu numéroté. Refus mealsDisabled, notFound, alreadyCancelled, refundExceedsPaid.',
      cancelReceiptSchema.omit({ schoolId: true, cancelledById: true }),
      { ...write, destructiveHint: true },
      (args) => cancelReceipt({ ...args, ...school, cancelledById: scope.userId })
    ),
  ]
}
