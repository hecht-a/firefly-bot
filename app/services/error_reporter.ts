import type { Logger } from '@adonisjs/core/logger'
import { FireflyApiError, FireflyUnavailableError } from '#services/firefly_client'
import type { Notifier } from '#discord/notifier'
import { clip } from '#lib/format'
import { Colors } from '#types/messages'
import { translator } from '#lib/i18n'

/**
 * Signale une erreur : log structuré + message dans `#firefly-logs`.
 *
 * Les pannes de Firefly (FireflyUnavailableError) ne sont pas reportées ici :
 * le client émet un seul événement `unavailable` par panne, relayé par le
 * provider, pour éviter d'inonder le salon pendant une coupure.
 */
export class ErrorReporter {
  constructor(
    private readonly logger: Logger,
    private readonly notifier: Notifier
  ) {}

  /**
   * @param context clé de `logs.context.*` (titre du message), ex. `importFailed`
   * @param data paramètres du titre
   */
  async report(context: string, error: unknown, data?: Record<string, unknown>): Promise<void> {
    this.logger.error({ err: error, context, ...data }, 'erreur')
    // Une panne de Firefly est déjà signalée une fois par l'état partagé
    // (voir FireflyAvailability), même enveloppée par la queue (`cause`).
    if (findCause(error, FireflyUnavailableError)) return
    const tr = await translator()
    await this.notifier.log({
      embeds: [
        {
          title: `❌ ${tr.t(`logs.context.${context}`, data)}`,
          description: clip(describe(error), 1800),
          color: Colors.error,
          timestamp: new Date().toISOString(),
        },
      ],
    })
  }
}

/**
 * Cherche une erreur d'un type donné dans la chaîne des `cause`.
 */
export function findCause<T extends Error>(
  error: unknown,
  type: abstract new (...args: any[]) => T
): T | null {
  let current: unknown = error
  for (let depth = 0; current && depth < 10; depth++) {
    if (current instanceof type) return current
    current = current instanceof Error ? current.cause : null
  }
  return null
}

/**
 * Résumé lisible d'une erreur, sans donnée sensible (pas de token, pas de body).
 */
export function describe(error: unknown): string {
  const apiError = findCause(error, FireflyApiError)
  if (apiError) error = apiError
  if (error instanceof FireflyApiError) {
    return `${error.message}\n\`\`\`\n${clip(error.details, 1500)}\n\`\`\``
  }
  if (error instanceof Error) return `${error.name} : ${error.message}`
  return String(error)
}
