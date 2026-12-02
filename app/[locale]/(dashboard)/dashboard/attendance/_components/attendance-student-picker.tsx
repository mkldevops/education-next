'use client'

import { Search, X } from 'lucide-react'
import { useId, useOptimistic, useRef, useState, useTransition } from 'react'
import { useRouter } from '@/i18n/routing'
import { type AttendancePeriodQuery, attendancePeriodHref } from './attendance-period-href'

export type AttendanceStudentOption = {
  studentId: string
  name: string
  classId: string
  className: string
}

const SEARCH_MIN = 2
const SUGGESTION_LIMIT = 8

function fold(value: string) {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

/**
 * Choix de plusieurs élèves parmi ceux des classes visibles : les élèves retenus vivent dans l'URL,
 * seule la saisie reste locale. La grille se restreint alors à leurs lignes.
 */
export function AttendanceStudentPicker({
  options,
  selected,
  query,
  max,
  labels,
}: {
  options: AttendanceStudentOption[]
  selected: AttendanceStudentOption[]
  query: Omit<AttendancePeriodQuery, 'studentIds'>
  max: number
  labels: { label: string; placeholder: string; noResults: string; remove: string; max: string }
}) {
  const router = useRouter()
  const listboxId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [, startTransition] = useTransition()
  const [optimistic, setOptimistic] = useOptimistic(selected)
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  const selectedIds = new Set(optimistic.map((student) => student.studentId))
  const words = fold(text).split(/\s+/).filter(Boolean)
  const searching = text.trim().length >= SEARCH_MIN && words.length > 0
  const full = optimistic.length >= max
  const suggestions = searching
    ? options
        .filter((option) => !selectedIds.has(option.studentId))
        .filter((option) => {
          const haystack = fold(option.name)
          return words.every((word) => haystack.includes(word))
        })
        .slice(0, SUGGESTION_LIMIT)
    : []
  const expanded = open && searching && !full

  const commit = (next: AttendanceStudentOption[]) => {
    startTransition(() => {
      setOptimistic(next)
      router.push(
        attendancePeriodHref({ ...query, studentIds: next.map((student) => student.studentId) })
      )
    })
  }
  const add = (option: AttendanceStudentOption) => {
    setText('')
    setActive(0)
    commit([...optimistic, option])
    inputRef.current?.focus()
  }
  const remove = (studentId: string) =>
    commit(optimistic.filter((student) => student.studentId !== studentId))

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && suggestions.length > 0) {
      event.preventDefault()
      setOpen(true)
      setActive((index) => (index + 1) % suggestions.length)
    } else if (event.key === 'ArrowUp' && suggestions.length > 0) {
      event.preventDefault()
      setActive((index) => (index - 1 + suggestions.length) % suggestions.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const option = expanded ? suggestions[active] : undefined
      if (option) add(option)
    } else if (event.key === 'Escape') {
      setOpen(false)
    } else if (event.key === 'Backspace' && text === '' && optimistic.length > 0) {
      remove(optimistic[optimistic.length - 1].studentId)
    }
  }

  return (
    <div className="relative">
      <div className="flex min-h-11 w-72 max-w-full flex-wrap items-center gap-1 rounded border border-alabaster-600 bg-white px-2 py-1 focus-within:border-graphite">
        <Search aria-hidden="true" className="size-4 shrink-0 text-graphite-600" />
        {optimistic.map((student) => (
          <span
            key={student.studentId}
            className="inline-flex items-center gap-1 rounded-full bg-info-subtle py-0.5 pr-1 pl-2 text-xs font-semibold text-info"
          >
            {student.name}
            <button
              type="button"
              onClick={() => remove(student.studentId)}
              aria-label={labels.remove.replace('{name}', student.name)}
              className="inline-flex size-5 items-center justify-center rounded-full hover:bg-white"
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label={labels.label}
          aria-expanded={expanded}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            expanded && suggestions[active] ? `${listboxId}-${active}` : undefined
          }
          value={text}
          disabled={full}
          placeholder={full ? labels.max : optimistic.length === 0 ? labels.placeholder : ''}
          onChange={(event) => {
            setText(event.target.value)
            setActive(0)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
          className="h-8 min-w-24 flex-1 bg-transparent text-sm text-graphite outline-none disabled:cursor-not-allowed"
        />
      </div>
      {expanded && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={labels.label}
          className="absolute top-full left-0 z-30 mt-1 max-h-72 w-72 overflow-y-auto rounded border border-alabaster-700 bg-white p-1 shadow-lg"
        >
          {suggestions.length === 0 ? (
            <p className="px-2 py-2 text-sm text-graphite-600">{labels.noResults}</p>
          ) : (
            suggestions.map((option, index) => (
              <button
                key={option.studentId}
                id={`${listboxId}-${index}`}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={index === active}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => add(option)}
                onMouseEnter={() => setActive(index)}
                className={`flex w-full items-center justify-between gap-2 rounded px-2 py-2 text-left text-sm ${index === active ? 'bg-alabaster-800' : ''}`}
              >
                <span className="truncate font-medium text-graphite">{option.name}</span>
                <span className="shrink-0 text-xs text-graphite-600">{option.className}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}
