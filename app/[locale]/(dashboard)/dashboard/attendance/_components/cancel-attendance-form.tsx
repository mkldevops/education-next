'use client'

import { Button, ConfirmDialog } from '@peaklab/ui'
import { Ban, RotateCcw } from 'lucide-react'
import { useState, useTransition } from 'react'
import { useRouter } from '@/i18n/routing'
import { cn } from '@/lib/utils'
import {
  cancelAttendanceOccurrenceAction,
  setAttendanceCancellationAction,
} from '../../../_lib/attendance-actions'

type ErrorLabels = {
  validationError: string
  notFound: string
  attendanceDisabled: string
  sessionCancelled: string
  invalidTransition: string
  unexpected: string
}

function errorMessage(result: unknown, errors: ErrorLabels) {
  return typeof result === 'string' && result in errors
    ? errors[result as keyof ErrorLabels]
    : errors.unexpected
}

export type CancellationConfirmation = {
  title: string
  description: string
  confirmLabel: string
  cancelLabel: string
}

type CommonProps = {
  label: string
  pendingLabel: string
  errors: ErrorLabels
  /** Étape de confirmation avant une annulation : absente pour un rétablissement. */
  confirmation?: CancellationConfirmation
  /** `menuitem` : rendu en ligne de menu (icône, pleine largeur) au lieu d'un bouton. */
  appearance?: 'button' | 'menuitem'
}

function CancellationButton({
  run,
  label,
  pendingLabel,
  errors,
  confirmation,
  appearance = 'button',
}: CommonProps & {
  run: () => Promise<unknown>
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const execute = async () => {
    try {
      const result = await run()
      if (result !== 'OK') {
        setError(errorMessage(result, errors))
        return
      }
      setError(null)
      router.refresh()
    } catch {
      setError(errors.unexpected)
    }
  }
  const onClick = confirmation ? undefined : () => startTransition(execute)
  const content = pending ? pendingLabel : label
  const Icon = confirmation ? Ban : RotateCcw
  const button =
    appearance === 'menuitem' ? (
      <button
        type="button"
        role="menuitem"
        disabled={pending}
        onClick={onClick}
        aria-busy={pending}
        className={cn(
          'flex w-full items-center gap-2 rounded px-2 py-2 text-left text-sm disabled:opacity-60',
          confirmation
            ? 'text-danger hover:bg-danger-subtle'
            : 'text-graphite hover:bg-alabaster-800'
        )}
      >
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        {content}
      </button>
    ) : (
      <Button
        size="sm"
        variant="outline"
        className="min-h-11"
        disabled={pending}
        onClick={onClick}
        aria-busy={pending}
      >
        {content}
      </Button>
    )
  return (
    <span
      className={
        appearance === 'menuitem' ? 'flex flex-col gap-1' : 'inline-flex flex-col items-start gap-1'
      }
    >
      {confirmation ? (
        <ConfirmDialog
          trigger={button}
          title={confirmation.title}
          description={confirmation.description}
          confirmLabel={confirmation.confirmLabel}
          cancelLabel={confirmation.cancelLabel}
          onConfirm={() => new Promise<void>((done) => startTransition(() => execute().then(done)))}
        />
      ) : (
        button
      )}
      {error && (
        <span
          role="alert"
          className={cn('text-sm text-red-700', appearance === 'menuitem' && 'px-2')}
        >
          {error}
        </span>
      )}
    </span>
  )
}

export function CancelAttendanceForm({
  sessionId,
  cancelled,
  label,
  pendingLabel,
  errors,
  confirmation,
  appearance,
}: CommonProps & {
  sessionId: string
  cancelled: boolean
}) {
  return (
    <CancellationButton
      run={() => setAttendanceCancellationAction({ sessionId, cancelled })}
      label={label}
      pendingLabel={pendingLabel}
      errors={errors}
      confirmation={confirmation}
      appearance={appearance}
    />
  )
}

export function CancelOccurrenceForm({
  classPeriodId,
  classScheduleSlotId,
  occurredOn,
  label,
  pendingLabel,
  errors,
  confirmation,
  appearance,
}: CommonProps & {
  classPeriodId: string
  classScheduleSlotId: string
  occurredOn: Date
}) {
  return (
    <CancellationButton
      run={() =>
        cancelAttendanceOccurrenceAction({ classPeriodId, classScheduleSlotId, occurredOn })
      }
      label={label}
      pendingLabel={pendingLabel}
      errors={errors}
      confirmation={confirmation}
      appearance={appearance}
    />
  )
}
