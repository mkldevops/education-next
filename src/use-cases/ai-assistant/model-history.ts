import type { UIMessage } from 'ai'
import {
  AI_ASSISTANT_CONTEXT,
  contextWindowStart,
  readContextSummary,
  recentTurnsStart,
} from '@/domain/ai-assistant'

type ToolPart = Extract<UIMessage['parts'][number], { toolCallId: string }>

const STALE_NOTE =
  'Ancien résultat retiré du contexte : extrait seulement, rappelle l’outil pour les données complètes.'

function staleOutput(output: unknown) {
  const text = typeof output === 'string' ? output : JSON.stringify(output)
  const max = AI_ASSISTANT_CONTEXT.staleToolExcerptChars
  return { note: STALE_NOTE, excerpt: text.length > max ? `${text.slice(0, max)}…` : text }
}

function withStaleOutputs(message: UIMessage): UIMessage {
  if (message.role !== 'assistant') return message
  return {
    ...message,
    parts: message.parts.map((part) =>
      'toolCallId' in part && part.state === 'output-available'
        ? ({ ...part, output: staleOutput(part.output) } as ToolPart)
        : part
    ),
  }
}

/**
 * Historique envoyé au modèle. L'historique reçu reste intact pour l'enregistrement ; le
 * modèle voit le dernier résumé, puis les messages qui le suivent, dont seuls les tours
 * récents gardent leurs résultats d'outils complets. Les plus anciens gardent l'appel et
 * un extrait, pour que le modèle sache quoi rappeler sans prendre l'extrait pour le tout.
 */
export function assistantModelHistory(
  messages: UIMessage[],
  seed: { question: string; heading: string }
): UIMessage[] {
  const start = contextWindowStart(messages)
  const recent = recentTurnsStart(messages, start)
  const window = messages
    .slice(start)
    .map((message, offset) => (start + offset < recent ? withStaleOutputs(message) : message))
  const summary =
    start > 0
      ? messages[start - 1].parts.map(readContextSummary).find((text) => text !== null)
      : null
  if (!summary) return window
  return [
    { id: 'context-summary-q', role: 'user', parts: [{ type: 'text', text: seed.question }] },
    {
      id: 'context-summary-a',
      role: 'assistant',
      parts: [{ type: 'text', text: `${seed.heading}\n\n${summary}` }],
    },
    ...window,
  ]
}
