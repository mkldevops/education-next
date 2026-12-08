import { APICallError, InvalidToolInputError, NoSuchToolError } from 'ai'

export type ProviderErrorCode =
  | 'invalidKey'
  | 'quotaExceeded'
  | 'providerRateLimited'
  | 'timeout'
  | 'providerError'

/**
 * Réduit toute erreur du fournisseur à un code que l'interface sait traduire.
 *
 * Le message d'origine ne traverse jamais : il peut citer l'URL appelée, le corps de la
 * réponse ou des fragments du prompt. Le détail va dans le journal du serveur, sans la
 * clé ni les images, et le navigateur ne reçoit que le code.
 */
export function toProviderErrorCode(error: unknown): ProviderErrorCode {
  if (APICallError.isInstance(error)) {
    const status = error.statusCode
    if (status === 401 || status === 403) return 'invalidKey'
    if (status === 402) return 'quotaExceeded'
    if (status === 429) return 'providerRateLimited'
    if (status === 408 || status === 504) return 'timeout'
    return 'providerError'
  }

  // `DOMException` n'hérite pas d'`Error` dans tous les environnements : on lit le nom.
  if (typeof error === 'object' && error !== null && 'name' in error) {
    const name = (error as { name: unknown }).name
    if (name === 'AbortError' || name === 'TimeoutError') return 'timeout'
  }

  return 'providerError'
}

/**
 * Texte d'erreur écrit dans le flux et enregistré avec la conversation.
 *
 * Un appel d'outil mal formé est une faute du modèle, pas une panne du fournisseur : le
 * nommer ainsi évite qu'au tour suivant le modèle relise `providerError` et annonce une
 * panne à l'administrateur au lieu de corriger ses arguments.
 */
export function toStreamErrorText(error: unknown): string {
  if (InvalidToolInputError.isInstance(error)) return 'invalidToolInput'
  if (NoSuchToolError.isInstance(error)) return 'unknownTool'
  return toProviderErrorCode(error)
}
