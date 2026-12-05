import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { assistantModelHistory } from './model-history'

const seed = { question: 'Où en était-on ?', heading: 'Résumé :' }
const say = (role: 'user' | 'assistant', text: string, index: number): UIMessage => ({
  id: `m${index}`,
  role,
  parts: [{ type: 'text', text }],
})
const tool = (index: number, output: string): UIMessage => ({
  id: `t${index}`,
  role: 'assistant',
  parts: [
    {
      type: 'tool-list_families',
      toolCallId: `c${index}`,
      state: 'output-available',
      input: {},
      output,
    },
  ],
})
const outputOf = (message: UIMessage) => {
  const part = message.parts[0]
  return 'output' in part ? part.output : undefined
}

describe('assistantModelHistory', () => {
  it('keeps recent tool results whole and shortens older ones', () => {
    const turns = [1, 2, 3].flatMap((turn) => [
      say('user', `q${turn}`, turn * 2),
      say('assistant', 'ok', turn * 2 + 1),
    ])
    const history = assistantModelHistory(
      [say('user', 'liste', 0), tool(1, 'x'.repeat(1_000)), ...turns, tool(9, 'recent')],
      seed
    )

    expect(outputOf(history[1])).toMatchObject({ excerpt: `${'x'.repeat(400)}…` })
    expect(outputOf(history.at(-1) as UIMessage)).toBe('recent')
  })

  it('opens with the summary pair and drops what it covers', () => {
    const summarized: UIMessage = {
      id: 'm1',
      role: 'assistant',
      parts: [
        { type: 'text', text: 'b' },
        { type: 'data-contextSummary', data: { text: '- Fait : rien' } },
      ],
    }
    const history = assistantModelHistory(
      [say('user', 'a', 0), summarized, say('user', 'suite', 2)],
      seed
    )

    expect(history.map(({ role }) => role)).toEqual(['user', 'assistant', 'user'])
    expect(history[1].parts[0]).toEqual({ type: 'text', text: 'Résumé :\n\n- Fait : rien' })
    expect(history[2].id).toBe('m2')
  })
})
