import type { Secret } from '@adonisjs/core/helpers'
import { clip } from '#lib/format'

/**
 * Le data importer a refusé ou raté l'import.
 */
export class ImporterError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null
  ) {
    super(message)
    this.name = 'ImporterError'
  }
}

/**
 * Pas de réponse dans le délai : l'import peut encore tourner côté importer.
 */
export class ImporterTimeoutError extends Error {
  constructor() {
    super('Le data importer n’a pas répondu à temps ; l’import continue peut-être.')
    this.name = 'ImporterTimeoutError'
  }
}

export interface ImporterClientConfig {
  url: string
  secret: Secret<string>
  directory: string
  timeoutMs?: number
}

/**
 * Déclenche l'import automatique du data importer Firefly
 * (`POST /autoimport`, actif avec CAN_POST_AUTOIMPORT=true).
 *
 * Le secret est envoyé dans le corps (pas dans l'URL) pour ne pas
 * apparaître dans les logs d'accès. La réponse n'arrive qu'à la fin de l'import.
 */
export class ImporterClient {
  constructor(private readonly config: ImporterClientConfig) {}

  async autoImport(): Promise<void> {
    let response: Response
    try {
      response = await fetch(`${this.config.url.replace(/\/$/, '')}/autoimport`, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          secret: this.config.secret.release(),
          directory: this.config.directory,
        }),
        signal: AbortSignal.timeout(this.config.timeoutMs ?? 15 * 60_000),
      })
    } catch (error) {
      if (isTimeout(error)) throw new ImporterTimeoutError()
      throw new ImporterError(
        `Data importer injoignable : ${error instanceof Error ? error.message : String(error)}`
      )
    }

    const text = await response.text().catch(() => '')
    const payload = parseJson(text)
    if (!response.ok) {
      throw new ImporterError(errorMessage(payload, text), response.status)
    }
    // Ex. {"error":"No files found."} renvoyé en 200
    if (payload && typeof payload.error === 'string') {
      throw new ImporterError(payload.error, response.status)
    }
  }
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/**
 * Message lisible depuis une réponse d'erreur Laravel (JSON ou page HTML).
 */
export function errorMessage(payload: Record<string, unknown> | null, text: string): string {
  for (const key of ['message', 'error', 'exception']) {
    if (payload && typeof payload[key] === 'string' && payload[key]) return clip(payload[key], 500)
  }
  const plain = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return plain ? clip(plain, 500) : 'Réponse vide du data importer'
}

function isTimeout(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; current && depth < 5; depth++) {
    if (current instanceof Error && /Timeout/i.test(current.name)) return true
    const code = (current as { code?: string }).code
    if (code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') return true
    current = current instanceof Error ? current.cause : null
  }
  return false
}
