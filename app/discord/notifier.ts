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
  /** Salon Discord d'une destination (réglage à chaud, `/config channel`). */
  resolveChannel: (key: ChannelKey) => Promise<string | null>
  logger: Logger
}

/**
 * Salon de destination pas encore configuré.
 */
export class ChannelNotConfiguredError extends Error {
  constructor(readonly channel: ChannelKey) {
    super(`Salon « ${channel} » non configuré : utiliser /config channel`)
    this.name = 'ChannelNotConfiguredError'
  }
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

  async channelId(key: ChannelKey): Promise<string> {
    const id = await this.config.resolveChannel(key)
    if (!id) throw new ChannelNotConfiguredError(key)
    return id
  }

  /**
   * Poste un message ; renvoie ses identifiants pour pouvoir l'éditer plus tard.
   */
  async send(message: OutgoingMessage): Promise<SentMessage> {
    const channelId = await this.channelId(message.channel)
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

  /**
   * Poste dans un salon ou un fil désigné par son identifiant (fil `/advice`).
   */
  async sendToChannel(channelId: string, message: Message): Promise<SentMessage> {
    const result = (await this.#rest.post(Routes.channelMessages(channelId), {
      body: renderMessage(message),
    })) as RESTPostAPIChannelMessageResult
    return { channelId, messageId: result.id }
  }

  /**
   * Archive un fil (il reste lisible ; un nouveau message le rouvre).
   */
  async archiveThread(threadId: string): Promise<void> {
    await this.#rest.patch(Routes.channel(threadId), { body: { archived: true } })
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
