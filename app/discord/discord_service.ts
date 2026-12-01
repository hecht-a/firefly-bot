import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  PermissionFlagsBits,
  REST,
  Routes,
  ThreadAutoArchiveDuration,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  type Message as DiscordMessage,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
  type ThreadChannel,
} from 'discord.js'
import type { Logger } from '@adonisjs/core/logger'
import type { Secret } from '@adonisjs/core/helpers'
import { renderPayload as renderMessage, renderModal } from '#discord/render'
import { buildCommandsBody } from '#discord/command_localization'
import { translator, type Translator } from '#lib/i18n'
import type {
  AccessLevel,
  CommandChannel,
  ComponentContext,
  ComponentHandler,
  ConversationIO,
  DeferMode,
  InteractionUser,
  SlashCommand,
  ThreadMessageHandler,
} from '#discord/types'
import type { ErrorReporter } from '#services/error_reporter'
import type { SettingsService } from '#services/settings_service'
import { Colors, type InteractionResult, type Message } from '#types/messages'

export interface DiscordServiceConfig {
  token: Secret<string>
  guildId: string
  ownerId: string
  logger: Logger
  reporter: ErrorReporter
  settings: SettingsService
  /**
   * Intent privilégié Message Content (`DISCORD_MESSAGE_CONTENT`). Doit aussi
   * être activé dans le portail Discord, sinon la connexion est refusée.
   */
  messageContent?: boolean
}

/** Niveau effectif d'un utilisateur ; `none` = aucune action possible. */
type UserAccess = AccessLevel | 'none'

function forbidden(tr: Translator): Message {
  return { embeds: [{ description: tr.t('common.forbidden'), color: Colors.danger }] }
}

function failure(tr: Translator): Message {
  return { embeds: [{ description: tr.t('common.failure'), color: Colors.danger }] }
}

/**
 * Connexion à la gateway Discord : enregistrement des commandes slash et
 * routage des interactions vers les gestionnaires des fonctionnalités.
 *
 * Aucun état en mémoire : tout ce qu'il faut pour traiter un clic est dans
 * le `customId` et la base, donc les boutons survivent aux redémarrages.
 */
export class DiscordService {
  readonly #client: Client
  readonly #commands = new Map<string, SlashCommand>()
  readonly #handlers = new Map<string, ComponentHandler>()
  readonly #messageHandlers: ThreadMessageHandler[] = []
  #listening = false

  constructor(private readonly config: DiscordServiceConfig) {
    // GuildMessages (non privilégié) : messages des fils /advice. Sans
    // MessageContent, Discord ne fournit que le contenu des messages qui
    // mentionnent le bot.
    const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages]
    if (config.messageContent) intents.push(GatewayIntentBits.MessageContent)
    this.#client = new Client({ intents })
  }

  get isReady(): boolean {
    return this.#client.isReady()
  }

  register(
    commands: SlashCommand[],
    handlers: ComponentHandler[],
    messageHandlers: ThreadMessageHandler[] = []
  ) {
    for (const command of commands) this.#commands.set(command.name, command)
    for (const handler of handlers) this.#handlers.set(`${handler.kind}:${handler.prefix}`, handler)
    this.#messageHandlers.push(...messageHandlers)
  }

  /**
   * Connexion à la gateway. Peut être rappelée après un échec : les écouteurs
   * ne sont posés qu'une fois (sinon chaque interaction serait traitée en double).
   */
  async start(): Promise<void> {
    if (!this.#listening) this.listen()
    await this.#client.login(this.config.token.release())
  }

  private listen() {
    this.#listening = true
    this.#client.on(Events.ClientReady, async (client) => {
      this.config.logger.info({ user: client.user.tag }, 'connecté à Discord')
      try {
        await this.publishCommands(client.application.id)
      } catch (error) {
        await this.config.reporter.report('commandsRegistration', error)
      }
    })
    this.#client.on(Events.InteractionCreate, (interaction) => {
      this.dispatch(interaction).catch((error) =>
        this.config.logger.error({ err: error }, 'interaction non traitée')
      )
    })
    this.#client.on(Events.MessageCreate, (message) => {
      this.onThreadMessage(message).catch((error) =>
        this.config.logger.error({ err: error }, 'message de fil non traité')
      )
    })
    this.#client.on(Events.Error, (error) =>
      this.config.logger.error({ err: error }, 'erreur client Discord')
    )
  }

  async stop(): Promise<void> {
    await this.#client.destroy()
  }

  /**
   * Enregistre les commandes slash sur le serveur (mise à jour instantanée,
   * contrairement aux commandes globales).
   */
  private async publishCommands(applicationId: string) {
    // Noms et descriptions traduits (français par défaut, anglais selon le client).
    const body = buildCommandsBody([...this.#commands.values()])
    const rest = new REST({ version: '10' }).setToken(this.config.token.release())
    await rest.put(Routes.applicationGuildCommands(applicationId, this.config.guildId), { body })
    this.config.logger.info({ count: body.length }, 'commandes slash enregistrées')
  }

  private async dispatch(interaction: Interaction) {
    if (interaction.isAutocomplete()) return this.onAutocomplete(interaction)
    if (!interaction.isRepliable()) return

    const access = await this.accessOf(interaction)
    const required = this.requiredAccess(interaction)
    if (!required) return
    if (!allows(access, required)) {
      this.config.logger.warn(
        { userId: interaction.user.id, required },
        'interaction refusée (droits insuffisants)'
      )
      await interaction.reply({
        ...renderMessage(forbidden(await translator())),
        flags: MessageFlags.Ephemeral,
      })
      return
    }

    if (interaction.isChatInputCommand()) return this.onCommand(interaction)
    if (interaction.isButton() || interaction.isStringSelectMenu()) {
      return this.onComponent(interaction, interaction.isButton() ? 'button' : 'select')
    }
    if (interaction.isModalSubmit()) return this.onModal(interaction)
  }

  /**
   * Niveau d'accès de l'auteur : propriétaire et « Gérer le serveur » = admin,
   * rôle autorisé (réglage `actorRoleId`) = actor. Seul le serveur configuré compte.
   */
  private async accessOf(interaction: Interaction): Promise<UserAccess> {
    return this.memberAccess({
      userId: interaction.user.id,
      guildId: interaction.inGuild() ? interaction.guildId : null,
      canManageGuild: interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ?? false,
      member: interaction.member,
    })
  }

  private async memberAccess(author: {
    userId: string
    guildId: string | null
    canManageGuild: boolean
    member: unknown
  }): Promise<UserAccess> {
    if (author.userId === this.config.ownerId) return 'admin'
    if (author.guildId !== this.config.guildId) return 'none'
    if (author.canManageGuild) return 'admin'
    const roleId = await this.config.settings.get('actorRoleId')
    return roleId && memberHasRole(author.member, roleId) ? 'actor' : 'none'
  }

  /**
   * Message posté dans un fil du serveur : transmis aux gestionnaires de
   * fils (`/advice`), qui ignorent les fils qui ne sont pas les leurs.
   */
  private async onThreadMessage(message: DiscordMessage) {
    if (!this.#messageHandlers.length || !message.inGuild() || !message.channel.isThread()) return
    if (message.author.id === this.#client.user?.id) return
    const access = await this.memberAccess({
      userId: message.author.id,
      guildId: message.guildId,
      canManageGuild: canManageGuild(message),
      member: message.member,
    })
    const botUserId = this.#client.user?.id ?? ''
    const incoming = {
      threadId: message.channelId,
      authorId: message.author.id,
      authorIsBot: message.author.bot,
      access,
      content: message.content,
      mentionsBot: message.mentions.users.has(botUserId),
      botUserId,
      messageContent: this.config.messageContent ?? false,
    }
    const io = threadIO(message.channel, message)
    for (const handler of this.#messageHandlers) await handler.handle(incoming, io)
  }

  /**
   * Niveau exigé par la commande ou le composant visé ; `null` si inconnu.
   */
  private requiredAccess(interaction: Interaction): AccessLevel | null {
    if (interaction.isChatInputCommand() || interaction.isAutocomplete()) {
      const command = this.#commands.get(interaction.commandName)
      return command ? (command.access ?? 'actor') : null
    }
    if (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isModalSubmit()) {
      const kind = interaction.isButton()
        ? 'button'
        : interaction.isModalSubmit()
          ? 'modal'
          : 'select'
      const handler = this.#handlers.get(`${kind}:${interaction.customId.split(':')[0]}`)
      return handler ? (handler.access ?? 'actor') : null
    }
    return null
  }

  private async onCommand(interaction: ChatInputCommandInteraction) {
    const command = this.#commands.get(interaction.commandName)
    if (!command) return
    await interaction.deferReply(command.ephemeral ? { flags: MessageFlags.Ephemeral } : {})
    const subcommand = interaction.options.getSubcommand(false) ?? undefined
    const definitions = subcommand
      ? (command.subcommands?.find((s) => s.name === subcommand)?.options ?? [])
      : (command.options ?? [])
    const options: Record<string, string | number | undefined> = {}
    for (const option of definitions) {
      const value = interaction.options.get(option.name)?.value
      options[option.name] = typeof value === 'boolean' ? String(value) : value
    }
    try {
      const result = await command.handle({
        user: toUser(interaction.user.id),
        subcommand,
        options,
        channel: commandChannel(interaction),
      })
      if (!command.ephemeral && result.type === 'reply' && result.ephemeral === true) {
        // Réponse différée publiquement : on la retire au profit d'un message
        // éphémère (ex. erreur de saisie qui n'a pas à rester dans le salon).
        await interaction.deleteReply()
        await interaction.followUp({
          ...renderMessage(result.message),
          flags: MessageFlags.Ephemeral,
        })
        return
      }
      await this.respondDeferred(interaction, result)
    } catch (error) {
      await this.config.reporter.report('command', error, { name: command.name })
      await interaction.editReply(renderMessage(failure(await translator()))).catch(() => {})
    }
  }

  private async onComponent(interaction: MessageComponentInteraction, kind: 'button' | 'select') {
    const [prefix, ...args] = interaction.customId.split(':')
    const handler = this.#handlers.get(`${kind}:${prefix}`)
    if (!handler) return
    const ctx: ComponentContext = {
      user: toUser(interaction.user.id),
      customId: interaction.customId,
      args,
      values: interaction.isStringSelectMenu() ? interaction.values : [],
      fields: {},
      message: { channelId: interaction.channelId, messageId: interaction.message.id },
    }
    await this.runHandler(interaction, handler, ctx)
  }

  private async onModal(interaction: ModalSubmitInteraction) {
    const [prefix, ...args] = interaction.customId.split(':')
    const handler = this.#handlers.get(`modal:${prefix}`)
    if (!handler) return
    const fields: Record<string, string> = {}
    for (const field of interaction.fields.fields.values()) {
      if ('value' in field && typeof field.value === 'string') fields[field.customId] = field.value
    }
    const ctx: ComponentContext = {
      user: toUser(interaction.user.id),
      customId: interaction.customId,
      args,
      values: [],
      fields,
      message:
        interaction.message && interaction.channelId
          ? { channelId: interaction.channelId, messageId: interaction.message.id }
          : null,
    }
    // Un modal soumis depuis un message peut éditer ce message.
    const handlerForCtx =
      handler.defer === 'update' && !interaction.isFromMessage()
        ? { ...handler, defer: 'reply' as const }
        : handler
    await this.runHandler(interaction, handlerForCtx, ctx)
  }

  private async runHandler(
    interaction: MessageComponentInteraction | ModalSubmitInteraction,
    handler: ComponentHandler,
    ctx: ComponentContext
  ) {
    await deferInteraction(interaction, handler.defer)
    try {
      const result = await handler.handle(ctx)
      if (handler.defer === 'none') {
        await respondImmediate(interaction, result)
      } else {
        await this.respondDeferred(interaction, result, handler.defer)
      }
    } catch (error) {
      await this.config.reporter.report('interaction', error, {
        kind: handler.kind,
        prefix: handler.prefix,
      })
      const reply = {
        ...renderMessage(failure(await translator())),
        flags: MessageFlags.Ephemeral as const,
      }
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(reply).catch(() => {})
      } else {
        await interaction.reply(reply).catch(() => {})
      }
    }
  }

  private async respondDeferred(
    interaction: ChatInputCommandInteraction | MessageComponentInteraction | ModalSubmitInteraction,
    result: InteractionResult,
    defer: DeferMode = 'reply'
  ) {
    switch (result.type) {
      case 'none':
        if (defer === 'reply') await interaction.deleteReply().catch(() => {})
        return
      case 'update':
        // Après deferUpdate, editReply édite le message d'origine.
        await interaction.editReply(renderMessage(result.message))
        return
      case 'reply':
        if (defer === 'update') {
          await interaction.followUp({
            ...renderMessage(result.message),
            flags: result.ephemeral === false ? undefined : MessageFlags.Ephemeral,
          })
        } else {
          const sent = await interaction.editReply(renderMessage(result.message))
          await result
            .onSent?.({ channelId: sent.channelId, messageId: sent.id })
            .catch((error) =>
              this.config.logger.warn({ err: error }, 'suivi du message envoyé en échec')
            )
        }
        return
      case 'modal':
        throw new Error('Un modal ne peut pas suivre une réponse différée (defer: none requis)')
    }
  }

  private async onAutocomplete(interaction: AutocompleteInteraction) {
    const required = this.requiredAccess(interaction)
    if (!required || !allows(await this.accessOf(interaction), required))
      return interaction.respond([])
    const command = this.#commands.get(interaction.commandName)
    const focused = interaction.options.getFocused(true)
    if (!command?.autocomplete) return interaction.respond([])
    try {
      const choices = await command.autocomplete(
        focused.name,
        String(focused.value),
        interaction.options.getSubcommand(false) ?? undefined
      )
      await interaction.respond(choices.slice(0, 25))
    } catch (error) {
      this.config.logger.warn({ err: error }, 'autocomplétion en échec')
      await interaction.respond([]).catch(() => {})
    }
  }
}

async function deferInteraction(
  interaction: MessageComponentInteraction | ModalSubmitInteraction,
  defer: DeferMode
) {
  if (defer === 'update') {
    if (interaction.isModalSubmit() && !interaction.isFromMessage()) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral })
    } else {
      await (interaction as MessageComponentInteraction).deferUpdate()
    }
  } else if (defer === 'reply') {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })
  }
}

async function respondImmediate(
  interaction: MessageComponentInteraction | ModalSubmitInteraction,
  result: InteractionResult
) {
  switch (result.type) {
    case 'modal':
      if (interaction.isModalSubmit())
        throw new Error('Impossible d’ouvrir un modal depuis un modal')
      await interaction.showModal(renderModal(result.modal))
      return
    case 'update':
      if (interaction.isModalSubmit() && !interaction.isFromMessage()) {
        await interaction.reply({ ...renderMessage(result.message), flags: MessageFlags.Ephemeral })
      } else {
        await (interaction as MessageComponentInteraction).update(renderMessage(result.message))
      }
      return
    case 'reply':
      await interaction.reply({
        ...renderMessage(result.message),
        flags: result.ephemeral === false ? undefined : MessageFlags.Ephemeral,
      })
      return
    case 'none':
      return
  }
}

/**
 * Salon de la commande ; seuls les salons texte du serveur acceptent un fil.
 */
function commandChannel(interaction: ChatInputCommandInteraction): CommandChannel | undefined {
  const channel = interaction.channel
  if (!channel) return undefined
  if (channel.type !== ChannelType.GuildText) return { id: channel.id }
  return {
    id: channel.id,
    openThread: async (name) => {
      const thread = await channel.threads.create({
        name,
        // Aligné sur la clôture des conversations après 24 h sans message.
        autoArchiveDuration: ThreadAutoArchiveDuration.OneDay,
        type: ChannelType.PublicThread,
      })
      return { id: thread.id, url: thread.url, io: threadIO(thread) }
    },
  }
}

/**
 * Envoi dans un fil, sans notification ; `origin` reçoit les réactions.
 */
function threadIO(thread: ThreadChannel, origin?: DiscordMessage): ConversationIO {
  return {
    send: async (text) => {
      await thread.send({ content: text, allowedMentions: { parse: [] } })
    },
    sendTyping: async () => {
      await thread.sendTyping()
    },
    react: async (emoji) => {
      await origin?.react(emoji)
    },
  }
}

function canManageGuild(message: DiscordMessage<true>): boolean {
  try {
    return message.member?.permissions.has(PermissionFlagsBits.ManageGuild) ?? false
  } catch {
    // Rôles du membre absents du cache : on s'en tient au rôle autorisé.
    return false
  }
}

function toUser(id: string): InteractionUser {
  return { id, mention: `<@${id}>` }
}

function allows(access: UserAccess, required: AccessLevel): boolean {
  if (access === 'admin') return true
  return access === 'actor' && required === 'actor'
}

/**
 * Rôles d'un membre : objet discord.js (cache) ou membre brut de l'API.
 */
function memberHasRole(member: unknown, roleId: string): boolean {
  if (!member || typeof member !== 'object') return false
  const roles = (member as { roles?: unknown }).roles
  if (Array.isArray(roles)) return roles.includes(roleId)
  const cache = (roles as { cache?: Map<string, unknown> } | undefined)?.cache
  return cache?.has(roleId) ?? false
}
