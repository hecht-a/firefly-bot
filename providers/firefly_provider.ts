import type { ApplicationService } from '@adonisjs/core/types'
import env from '#start/env'
import botConfig from '#config/bot'
import { FireflyClient } from '#services/firefly_client'
import { Notifier } from '#discord/notifier'
import { ErrorReporter } from '#services/error_reporter'
import { Colors } from '#types/messages'
import { transition } from '#services/firefly_availability'
import { ImporterClient } from '#services/importer_client'
import { SettingsService } from '#services/settings_service'
import { AiClient } from '#services/ai/ai_client'
import { translator } from '#lib/i18n'

/**
 * Services disponibles dans tous les environnements (serveur, Ace, tests) :
 * client Firefly, publication Discord (REST) et signalement d'erreurs.
 */
export default class FireflyProvider {
  constructor(protected app: ApplicationService) {}

  register() {
    // Une seule instance par process : son cache court partage les réglages.
    this.app.container.singleton(SettingsService, () => new SettingsService())

    this.app.container.singleton(Notifier, async (resolver) => {
      const logger = await resolver.make('logger')
      const settings = await resolver.make(SettingsService)
      return new Notifier({
        token: env.get('DISCORD_TOKEN'),
        resolveChannel: async (key) => (await settings.get('channels'))[key],
        logger,
      })
    })

    // Conseils IA : sans ANTHROPIC_API_KEY, le client est créé mais inactif.
    this.app.container.singleton(AiClient, async (resolver) => {
      return new AiClient({
        apiKey: env.get('ANTHROPIC_API_KEY'),
        settings: await resolver.make(SettingsService),
        notifier: await resolver.make(Notifier),
      })
    })

    this.app.container.singleton(ErrorReporter, async (resolver) => {
      return new ErrorReporter(await resolver.make('logger'), await resolver.make(Notifier))
    })

    // Import forcé (/import) : disponible seulement si IMPORTER_SECRET est défini.
    this.app.container.singleton(ImporterClient, () => {
      const secret = env.get('IMPORTER_SECRET')
      if (!secret?.release()) throw new Error('IMPORTER_SECRET manquant : import forcé désactivé')
      return new ImporterClient({
        url: botConfig.importer.url,
        directory: botConfig.importer.directory,
        secret,
      })
    })

    this.app.container.singleton(FireflyClient, async (resolver) => {
      const logger = await resolver.make('logger')
      const notifier = await resolver.make(Notifier)
      const client = new FireflyClient({
        baseUrl: botConfig.firefly.url,
        token: env.get('FIREFLY_TOKEN'),
        logger,
      })

      // Une seule alerte par panne (tous process confondus), puis un message au retour.
      const onTransition = (to: 'up' | 'down', post: () => Promise<void>) => {
        transition(to)
          .then((changed) => (changed ? post() : undefined))
          .catch((err) => logger.error({ err }, 'suivi de disponibilité Firefly en échec'))
      }
      client.on('unavailable', (error) => {
        onTransition('down', async () => {
          const tr = await translator()
          await notifier.log({
            embeds: [
              {
                title: tr.t('logs.fireflyDown.title'),
                description: tr.t('logs.fireflyDown.description', { error: error.message }),
                color: Colors.error,
                timestamp: new Date().toISOString(),
              },
            ],
          })
        })
      })
      client.on('recovered', () => {
        onTransition('up', async () => {
          const tr = await translator()
          await notifier.log({
            embeds: [
              {
                title: tr.t('logs.fireflyUp.title'),
                color: Colors.success,
                timestamp: new Date().toISOString(),
              },
            ],
          })
        })
      })
      return client
    })
  }

  /**
   * Tous les process (serveur, worker, commandes Ace) reprennent les réglages
   * de l'environnement au premier démarrage : le worker n'utilise jamais les
   * valeurs par défaut en attendant le serveur. Idempotent.
   */
  async ready() {
    if (this.app.getEnvironment() === 'test') return
    try {
      const settings = await this.app.container.make(SettingsService)
      await settings.seed()
    } catch (error) {
      const logger = await this.app.container.make('logger')
      logger.warn({ err: error }, 'reprise des réglages impossible (migrations en attente ?)')
    }
  }
}
