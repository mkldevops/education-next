import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const pushMock = vi.fn()
vi.mock('@/i18n/routing', () => ({ useRouter: () => ({ push: pushMock }) }))
vi.mock('lucide-react', () => ({ Search: () => null, X: () => null }))

const { AttendanceStudentPicker } = await import('./attendance-student-picker')

const adam = { studentId: 'st-1', name: 'Moussa Adam', classId: 'cm1', className: 'CM1' }
const yanis = { studentId: 'st-2', name: 'Benali Yanis', classId: 'cm2', className: 'CM2' }
const sara = { studentId: 'st-3', name: 'Benali Sara', classId: 'cm1', className: 'CM1' }

const labels = {
  label: 'Filtrer par élève',
  placeholder: 'Élève',
  noResults: 'Aucun élève',
  remove: 'Retirer {name}',
  max: 'Maximum atteint',
}

function renderPicker(selected = [adam], max = 8) {
  render(
    <AttendanceStudentPicker
      options={[adam, yanis, sara]}
      selected={selected}
      query={{ range: '2w', classId: 'cm1' }}
      max={max}
      labels={labels}
    />
  )
  return screen.getByRole('combobox', { name: labels.label })
}

beforeEach(() => pushMock.mockClear())

describe('AttendanceStudentPicker', () => {
  it('suggests unselected students from two letters, ignoring accents', () => {
    const input = renderPicker()
    fireEvent.change(input, { target: { value: 'b' } })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: 'BÉN' } })
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Benali YanisCM2',
      'Benali SaraCM1',
    ])
    fireEvent.change(input, { target: { value: 'moussa' } })
    expect(screen.getByText(labels.noResults)).toBeInTheDocument()
  })

  it('adds a student to the URL selection from the keyboard', () => {
    const input = renderPicker()
    fireEvent.change(input, { target: { value: 'benali' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(pushMock).toHaveBeenCalledWith(
      '/dashboard/attendance?range=2w&classId=cm1&student=st-1&student=st-3'
    )
  })

  it('removes a student from the chip or with backspace', () => {
    const input = renderPicker([adam, yanis])
    fireEvent.click(screen.getByRole('button', { name: 'Retirer Moussa Adam' }))
    expect(pushMock).toHaveBeenLastCalledWith(
      '/dashboard/attendance?range=2w&classId=cm1&student=st-2'
    )

    fireEvent.keyDown(input, { key: 'Backspace' })
    expect(pushMock).toHaveBeenCalledTimes(2)
  })

  it('stops accepting students at the maximum', () => {
    const input = renderPicker([adam, yanis], 2)
    expect(input).toBeDisabled()
    expect(input).toHaveAttribute('placeholder', labels.max)
  })
})
