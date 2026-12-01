import { REST, Routes, type RESTPostAPIChannelMessageResult } from 'discord.js'
import type { Logger } from '@adonisjs/core/logger'
import type { Secret } from '@adonisjs/core/helpers'
import { renderMessage } from '#discord/render'
import type { ChannelKey, Message, OutgoingMessage } from '#types/messages'

export interface SentMessage {
  channelId: string
  messageId: string
}

export interface NotifierConfig {
  token: Secret<string>
  channels: Record<ChannelKey, string>
  logger: Logger
}

/**
 * Publication de messages Discord via l'API REST.
 *
 * N'utilise pas la gateway : fonctionne aussi bien dans le serveur que dans
 * une commande Ace lancée à la main (`node ace firefly:report`).
 */
export class Notifier {
  readonly #rest: REST

  constructor(private readonly config: NotifierConfig) {
    this.#rest = new REST({ version: '10' }).setToken(config.token.release())
  }

  channelId(key: ChannelKey): string {
    return this.config.channels[key]
  }

  /**
   * Poste un message ; renvoie ses identifiants pour pouvoir l'éditer plus tard.
   */
  async send(message: OutgoingMessage): Promise<SentMessage> {
    const channelId = this.channelId(message.channel)
    const result = (await this.#rest.post(Routes.channelMessages(channelId), {
      body: renderMessage(message),
      files: message.files?.map((file) => ({ name: file.name, data: file.data })),
    })) as RESTPostAPIChannelMessageResult
    return { channelId, messageId: result.id }
  }

  async sendAll(messages: OutgoingMessage[]): Promise<SentMessage[]> {
    const sent: SentMessage[] = []
    for (const message of messages) sent.push(await this.send(message))
    return sent
  }

  async edit(ref: SentMessage, message: Message): Promise<void> {
    await this.#rest.patch(Routes.channelMessage(ref.channelId, ref.messageId), {
      body: renderMessage(message),
      files: message.files?.map((file) => ({ name: file.name, data: file.data })),
    })
  }

  /**
   * Envoi « au mieux » vers `#firefly-logs` : n'échoue jamais (le salon de logs
   * ne doit pas faire tomber le traitement qui signale une erreur).
   */
  async log(message: Omit<OutgoingMessage, 'channel'>): Promise<void> {
    try {
      await this.send({ ...message, channel: 'logs' })
    } catch (error) {
      this.config.logger.error({ err: error }, 'impossible de poster dans le salon de logs')
    }
  }
}
