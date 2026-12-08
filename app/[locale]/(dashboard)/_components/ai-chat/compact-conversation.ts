import type { UIMessage } from 'ai'
import {
  AI_ASSISTANT_LIMITS,
  assistantContextLoad,
  CONTEXT_SUMMARY_PART,
  contextWindowStart,
} from '@/domain/ai-assistant'

const BLOCKING_ERRORS = new Set(['tooManyMessages', 'tooManyImages'])

/**
 * Quand proposer de poursuivre dans une nouvelle conversation : refusée par une borne, ou
 * près d'une borne sans résumé possible (rien d'antérieur aux tours récents, ou le résumé
 * automatique a échoué). Un texte trop long n'y est pour rien, sauf si les résultats
 * d'outils rejoués sont la cause.
 */
export function compactOffer(messages: UIMessage[], errorCode: string | null, autoFailed = false) {
  if (messages.length === 0) return null
  const load = assistantContextLoad(messages)
  if (
    errorCode &&
    (BLOCKING_ERRORS.has(errorCode) || (errorCode === 'messageTooLong' && load.toolBudget))
  ) {
    return 'blocked' as const
  }
  if (!load.heavy) return null
  return load.summarizeThrough === null || autoFailed ? ('heavy' as const) : null
}

/**
 * Message qui recevra le résumé automatique : la fenêtre du modèle approche d'une borne et
 * des tours plus anciens que les récents peuvent se résumer.
 */
export function autoSummaryTarget(messages: UIMessage[]) {
  const load = assistantContextLoad(messages)
  const target =
    load.heavy && load.summarizeThrough !== null ? messages[load.summarizeThrough] : undefined
  return target?.role === 'assistant' ? target : null
}

/** Ce que résume le résumé automatique : le résumé précédent et les tours qui le suivent. */
export function autoSummaryRequest(messages: UIMessage[], throughId: string) {
  const end = messages.findIndex((message) => message.id === throughId)
  const start = Math.max(contextWindowStart(messages) - 1, 0)
  return compactRequest(messages.slice(start, end + 1)).messages
}

/** Pose le résumé sur le dernier message qu'il couvre ; sans ce message, rien ne change. */
export function withContextSummary(messages: UIMessage[], throughId: string, summary: string) {
  if (!messages.some((message) => message.id === throughId)) return messages
  return messages.map((message) =>
    message.id === throughId
      ? {
          ...message,
          parts: [
            ...message.parts.filter((part) => part.type !== CONTEXT_SUMMARY_PART),
            { type: CONTEXT_SUMMARY_PART, data: { text: summary } } as UIMessage['parts'][number],
          ],
        }
      : message
  )
}

const textOf = (message: UIMessage) =>
  message.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')
    .trim()

/**
 * Ce que le résumé reçoit : aucune pièce jointe (seul son nom reste) ; la dernière question
 * restée sans réponse n'est pas résumée mais reprise telle quelle dans le champ.
 */
export function compactRequest(messages: UIMessage[]) {
  const last = messages.at(-1)
  const pending = last?.role === 'user' ? last : null
  const history = pending ? messages.slice(0, -1) : messages
  return {
    draft: pending ? textOf(pending) : '',
    messages: history
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => ({
        role: message.role,
        parts: message.parts.map((part) =>
          part.type === 'file' ? { type: 'file', filename: part.filename } : part
        ),
      })),
  }
}

/** Titre repris de la première question, borné comme celui d'une conversation enregistrée. */
export function compactTitle(messages: UIMessage[]) {
  const first = messages.find((message) => message.role === 'user')
  const text = first ? textOf(first).replace(/\s+/g, ' ') : ''
  return text.length > 60 ? `${text.slice(0, 59)}…` : text
}

/**
 * Amorce de la nouvelle conversation : une question puis le résumé en réponse, car un
 * historique qui commence par l'assistant est refusé par certains fournisseurs. Le tout
 * reste sous `maxTextChars`, la borne de chaque message rejoué.
 */
export function compactSeed(question: string, heading: string, summary: string): UIMessage[] {
  const answer = `${heading}\n\n${summary}`.slice(0, AI_ASSISTANT_LIMITS.maxTextChars)
  return [
    { id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text: question }] },
    { id: crypto.randomUUID(), role: 'assistant', parts: [{ type: 'text', text: answer }] },
  ]
}
