import type { ApplicationService } from '@adonisjs/core/types'
import env from '#start/env'
import botConfig from '#config/bot'
import { DiscordService } from '#discord/discord_service'
import { loadInteractions } from '#discord/registry'
import { ErrorReporter } from '#services/error_reporter'
import { SettingsService } from '#services/settings_service'

/**
 * Connexion à la gateway Discord, uniquement dans le serveur (`web`) :
 * les commandes Ace publient via REST sans ouvrir de gateway.
 */
export default class DiscordProvider {
  constructor(protected app: ApplicationService) {}

  register() {
    this.app.container.singleton(DiscordService, async (resolver) => {
      return new DiscordService({
        token: env.get('DISCORD_TOKEN'),
        guildId: botConfig.guildId,
        ownerId: botConfig.ownerId,
        logger: await resolver.make('logger'),
        reporter: await resolver.make(ErrorReporter),
        settings: await resolver.make(SettingsService),
        messageContent: botConfig.messageContent,
      })
    })
  }

  async ready() {
    const discord = await this.app.container.make(DiscordService)
    const { commands, handlers, messageHandlers } = await loadInteractions()
    discord.register(commands, handlers, messageHandlers)
    await this.connect(discord)
  }

  /**
   * Un token invalide est une erreur de configuration : le serveur s'arrête.
   * Une panne réseau ou Discord ne doit pas boucler en redémarrage : on
   * réessaie en arrière-plan (le health check reste rouge en attendant).
   */
  private async connect(discord: DiscordService, attempt = 1): Promise<void> {
    try {
      await discord.start()
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'TokenInvalid') {
        throw new Error('DISCORD_TOKEN invalide : Discord a refusé la connexion', { cause: error })
      }
      const delayMs = Math.min(5 * 60_000, 5_000 * 2 ** (attempt - 1))
      const logger = await this.app.container.make('logger')
      logger.error({ err: error, attempt, retryInMs: delayMs }, 'connexion Discord impossible')
      setTimeout(() => void this.connect(discord, attempt + 1).catch(() => {}), delayMs).unref()
    }
  }

  async shutdown() {
    const discord = await this.app.container.make(DiscordService)
    await discord.stop()
  }
}
