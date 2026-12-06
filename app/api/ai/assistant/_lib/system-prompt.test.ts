import { describe, expect, it } from 'vitest'
import { buildAssistantSystemPrompt } from './system-prompt'

const context = {
  paymentsEnabled: true,
  today: '2026-12-05',
  page: null,
  period: { id: 'period-1', name: '2026-2027' },
}

describe('buildAssistantSystemPrompt', () => {
  it('sends a student who cannot be found to the archived search', () => {
    const prompt = buildAssistantSystemPrompt(context)

    expect(prompt).toContain('`includeArchived: true`')
    expect(prompt).toContain('before saying they do not exist')
  })

  it('reinstates through the draft tools and flags what the return does not resume', () => {
    const prompt = buildAssistantSystemPrompt(context)

    expect(prompt).toContain('`preview_reinstate_student`')
    expect(prompt).toContain('`commit_reinstate_student`')
    expect(prompt).toContain('`preview_enroll_family`')
    expect(prompt).toContain('`mealsNotResumed`')
    expect(prompt).toContain('`childcareNotResumed`')
  })

  it('groups students in a family through merge, after a split when others stay', () => {
    const prompt = buildAssistantSystemPrompt(context)

    expect(prompt).toContain('`preview_merge_families`')
    expect(prompt).toContain('`preview_split_family`')
    expect(prompt).toContain('Reinstate an archived student before changing its family')
  })

  it('records attendance on validated calls instead of refusing them', () => {
    const prompt = buildAssistantSystemPrompt(context)

    expect(prompt).toContain('`preview_record_attendance`')
    expect(prompt).toContain('`commit_record_attendance`')
    expect(prompt).toContain('It corrects a validated call too')
    expect(prompt).not.toContain('A validated call can no longer receive students')
  })

  it("proposes the sibling's discount when no amount is given", () => {
    const prompt = buildAssistantSystemPrompt(context)

    expect(prompt).toContain('remise sur les tarifs entiers')
    expect(prompt).toContain('`get_family_payments`')
    expect(prompt).toContain("sibling's discount: the approval card confirms the amount")
  })

  it('leaves discounts out when payments are disabled', () => {
    const prompt = buildAssistantSystemPrompt({ ...context, paymentsEnabled: false })

    expect(prompt).not.toContain('remise sur les tarifs entiers')
    expect(prompt).not.toContain('`preview_update_enrollment`')
    expect(prompt).toContain('`preview_reinstate_student`')
  })

  it('chains the dependent steps of one request on the approval cards alone', () => {
    const prompt = buildAssistantSystemPrompt(context)

    expect(prompt).toContain('go straight on to the next step')
    expect(prompt).toContain('The cards are the only confirmations')
  })
})
