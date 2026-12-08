import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import * as Sentry from '@sentry/nextjs'
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  generateId,
  type ModelMessage,
  stepCountIs,
  streamText,
} from 'ai'
import { after, NextResponse } from 'next/server'
import { AI_ASSISTANT_LIMITS, resolveAiAssistantModel } from '@/domain/ai-assistant'
import { getSelectedPeriod } from '@/features/dashboard/period'
import { getSchoolContext, isActiveSchoolAdmin } from '@/lib/school-context'
import { assistantModelHistory } from '@/use-cases/ai-assistant/model-history'
import { normalizeChatMessages } from '@/use-cases/ai-assistant/normalize-chat-messages'
import { sanitizeImage } from '@/use-cases/ai-assistant/sanitize-image'
import { saveConversation } from '@/use-cases/ai-assistant/save-conversation'
import { findSelectedFamily } from '@/use-cases/ai-assistant/selected-family'
import { isPaymentsEnabled } from '@/use-cases/config/is-payments-enabled'
import { purgeExpiredDrafts } from '@/use-cases/mcp/purge-expired-drafts'
import { isAiAssistantEnabled } from '@/use-cases/platform-settings/is-ai-assistant-enabled'
import { readOpenRouterApiKey } from '@/use-cases/platform-settings/openrouter-api-key'
import { toProviderErrorCode, toStreamErrorText } from '../_lib/provider-error'
import { isSameOriginJsonRequest } from '../_lib/same-origin'
import { buildAssistantTools, toolApprovalSecret } from './_lib/assistant-tools'
import { prepareAssistantStep } from './_lib/commit-after-preview'
import { writeTurnWithContinuations } from './_lib/continue-truncated'
import { isAssistantUserRateLimited } from './_lib/rate-limit'
import { buildAssistantSystemPrompt } from './_lib/system-prompt'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 120

const REFUSAL_STATUS = {
  invalidRequest: 400,
  tooManyMessages: 400,
  messageTooLong: 400,
  tooManyImages: 400,
  imageTooLarge: 413,
  forbiddenFile: 415,
  unreadableImage: 422,
} as const

const SEED = {
  question: 'Où en était-on au début de cette conversation ?',
  heading:
    'Résumé du début de la conversation (les actions non validées ne sont pas faites ; les outils sont à recharger) :',
}

const PAGE_PATTERN = /^\/[\w\-/]{0,200}$/

function denied(error: string, status: number) {
  return NextResponse.json({ error }, { status })
}

function readConversationId(body: unknown) {
  return typeof body === 'object' && body !== null && 'id' in body ? body.id : null
}

function readFamilyId(body: unknown) {
  return typeof body === 'object' && body !== null && 'familyId' in body ? body.familyId : null
}

function readPage(body: unknown) {
  if (typeof body !== 'object' || body === null || !('page' in body)) return null
  return typeof body.page === 'string' && PAGE_PATTERN.test(body.page) ? body.page : null
}

/**
 * Assistant général : mêmes gardes que l'assistant d'inscription, mais le modèle reçoit
 * le catalogue d'outils du MCP, cantonné à l'école de la session.
 *
 * Les lectures et les aperçus s'exécutent directement. Chaque écriture s'arrête sur une
 * demande de validation ; la réponse de l'administrateur revient au tour suivant, signée
 * par le serveur, et l'AI SDK refuse une approbation dont la signature ne correspond pas.
 * Session, rôle et drapeaux sont relus à chaque tour : une approbation n'exécute rien
 * pour un appelant qui a perdu ses droits entre-temps.
 */
export async function POST(request: Request) {
  try {
    if (!isSameOriginJsonRequest(request)) return denied('forbidden', 403)

    const context = await getSchoolContext()
    if (!context) return denied('unauthorized', 401)
    if (!isActiveSchoolAdmin(context)) return denied('forbidden', 403)

    const now = new Date()
    after(() => purgeExpiredDrafts(now))

    if (!(await isAiAssistantEnabled())) return denied('aiAssistantDisabled', 503)

    const apiKey = await readOpenRouterApiKey()
    if (apiKey === null) return denied('aiAssistantNotConfigured', 503)

    if (isAssistantUserRateLimited(`${context.userId}:${context.schoolId}`)) {
      return denied('tooManyRequests', 429)
    }

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return denied('invalidRequest', 400)
    }

    const paymentsEnabled = await isPaymentsEnabled(context.schoolId)
    const approvalSecret = toolApprovalSecret()
    const { tools, toolApproval, toolNames } = buildAssistantTools(
      {
        schoolId: context.schoolId,
        userId: context.userId,
        paymentsEnabled,
        owner: { kind: 'ADMIN_SESSION', userId: context.userId },
      },
      approvalSecret
    )

    const normalized = await normalizeChatMessages(body, sanitizeImage, { toolNames })
    if (normalized.status !== 'OK') {
      return denied(normalized.status, REFUSAL_STATUS[normalized.status])
    }

    // L'historique reçu s'enregistre tel quel ; le modèle n'en voit que la fenêtre allégée.
    const messages = await convertToModelMessages(
      assistantModelHistory(normalized.messages, SEED),
      {
        tools,
        ignoreIncompleteToolCalls: true,
      }
    )

    const [period, family] = await Promise.all([
      getSelectedPeriod(context.schoolId),
      findSelectedFamily(context.schoolId, readFamilyId(body)),
    ])
    const openrouter = createOpenRouter({ apiKey })
    const model = openrouter(resolveAiAssistantModel(process.env.AI_ASSISTANT_MODEL), {
      reasoning: { max_tokens: AI_ASSISTANT_LIMITS.maxReasoningTokens },
    })
    const system = buildAssistantSystemPrompt({
      paymentsEnabled,
      today: now.toISOString().slice(0, 10),
      page: readPage(body),
      period,
      family,
    })
    const abortSignal = AbortSignal.timeout(AI_ASSISTANT_LIMITS.agentTimeoutMs)

    const runTurn = (history: ModelMessage[], continuing: boolean) =>
      streamText({
        model,
        system,
        messages: history,
        tools,
        toolApproval,
        ...(approvalSecret ? { experimental_toolApprovalSecret: approvalSecret } : {}),
        // Une relance ne fait que terminer le texte coupé : aucun outil, une seule étape.
        ...(continuing
          ? { activeTools: [], toolChoice: 'none' as const, stopWhen: stepCountIs(1) }
          : {
              stopWhen: stepCountIs(AI_ASSISTANT_LIMITS.maxAgentSteps),
              prepareStep: ({ steps }: { steps: Parameters<typeof prepareAssistantStep>[0] }) =>
                prepareAssistantStep(steps, toolNames, AI_ASSISTANT_LIMITS.maxAgentSteps, history),
            }),
        maxOutputTokens: AI_ASSISTANT_LIMITS.maxOutputTokens,
        abortSignal,
        onError: ({ error }) => {
          const code = toProviderErrorCode(error)
          console.error('[api/ai/assistant] provider error:', code)
          Sentry.captureException(error, { tags: { feature: 'ai-assistant', code } })
        },
        onAbort: ({ steps }) => {
          Sentry.captureMessage('AI assistant turn aborted', {
            level: 'warning',
            tags: { feature: 'ai-assistant' },
            extra: { steps: steps.length },
          })
        },
        onFinish: ({ finishReason, steps }) => {
          // `length` se relance plus bas ; seule une coupure restée après les relances remonte.
          if (finishReason === 'stop' || finishReason === 'tool-calls' || finishReason === 'length')
            return
          Sentry.captureMessage(`AI assistant turn ended: ${finishReason}`, {
            level: 'warning',
            tags: { feature: 'ai-assistant', finishReason },
            extra: { steps: steps.length },
          })
        },
      })

    const scope = { schoolId: context.schoolId, userId: context.userId }
    const conversationId = readConversationId(body)

    // Une réponse coupée par la limite de jetons se poursuit dans le même message : le texte
    // de chaque relance s'ajoute au précédent. Au-delà des relances permises, le message est
    // marqué `truncated` et l'interface prévient l'administrateur au lieu de finir sur un mot.
    const stream = createUIMessageStream({
      originalMessages: normalized.messages,
      generateId,
      onError: (error) => toStreamErrorText(error),
      execute: ({ writer }) =>
        writeTurnWithContinuations({
          writer,
          history: messages,
          runTurn,
          maxContinuations: AI_ASSISTANT_LIMITS.maxContinuations,
          onError: (error) => toStreamErrorText(error),
          onTruncated: (continuations) => {
            Sentry.captureMessage('AI assistant turn ended: length', {
              level: 'warning',
              tags: { feature: 'ai-assistant', finishReason: 'length' },
              extra: { continuations },
            })
          },
        }),
      // La conversation s'enregistre à la fin de chaque tour, photos retirées : l'historique
      // suit l'administrateur d'un appareil à l'autre.
      onEnd: async ({ messages: finished }) => {
        await saveConversation(scope, conversationId, finished)
      },
    })

    return createUIMessageStreamResponse({ stream })
  } catch (error) {
    console.error('[api/ai/assistant] unexpected error:', error)
    Sentry.captureException(error, { tags: { feature: 'ai-assistant' } })
    return denied('serverError', 500)
  }
}

export function GET() {
  return denied('methodNotAllowed', 405)
}
