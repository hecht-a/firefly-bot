/**
 * Sérialisation des erreurs dans les logs (pino), sans données sensibles.
 *
 * Le sérialiseur par défaut copie tous les champs de l'erreur : pour une
 * DiscordAPIError cela inclut le corps envoyé (embed avec montants et
 * libellés) et l'URL (qui contient le token d'interaction) ; pour une
 * FireflyApiError, un extrait de la réponse. On ne garde que l'essentiel.
 */
export interface SerializedError {
  type: string
  message: string
  code?: string | number
  status?: number
  method?: string
  stack?: string
  cause?: SerializedError
}

const MAX_DEPTH = 5

export function serializeError(error: unknown, depth = 0): SerializedError {
  if (!(error instanceof Error)) return { type: typeof error, message: String(error) }
  const fields = error as Error & { code?: unknown; status?: unknown; method?: unknown }
  return {
    type: error.name,
    message: error.message,
    code:
      typeof fields.code === 'string' || typeof fields.code === 'number' ? fields.code : undefined,
    status: typeof fields.status === 'number' ? fields.status : undefined,
    method: typeof fields.method === 'string' ? fields.method : undefined,
    stack: error.stack,
    cause: error.cause && depth < MAX_DEPTH ? serializeError(error.cause, depth + 1) : undefined,
  }
}
