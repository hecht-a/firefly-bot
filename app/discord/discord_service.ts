import {
  ApplicationCommandOptionType,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  REST,
  Routes,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Interaction,
  type MessageComponentInteraction,
  type ModalSubmitInteraction,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js'
import type { Logger } from '@adonisjs/core/logger'
import type { Secret } from '@adonisjs/core/helpers'
import { renderPayload as renderMessage, renderModal } from '#discord/render'
import type {
  CommandOption,
  ComponentContext,
  ComponentHandler,
  DeferMode,
  InteractionUser,
  SlashCommand,
} from '#discord/types'
import type { ErrorReporter } from '#services/error_reporter'
import { Colors, type InteractionResult, type Message } from '#types/messages'

export interface DiscordServiceConfig {
  token: Secret<string>
  guildId: string
  ownerId: string
  logger: Logger
  reporter: ErrorReporter
}

const OPTION_TYPES = {
  string: ApplicationCommandOptionType.String,
  number: ApplicationCommandOptionType.Number,
  integer: ApplicationCommandOptionType.Integer,
} as const

const FORBIDDEN: Message = {
  embeds: [
    {
      description: '⛔ Seul le propriétaire du bot peut utiliser cette action.',
      color: Colors.danger,
    },
  ],
}

const FAILURE: Message = {
  embeds: [
    {
      description: '❌ L’action a échoué. Le détail est dans #firefly-logs, tu peux réessayer.',
      color: Colors.danger,
    },
  ],
}

/**
 * Connexion à la gateway Discord : enregistrement des commandes slash et
 * routage des interactions vers les gestionnaires des fonctionnalités.
 *
 * Aucun état en mémoire : tout ce qu'il faut pour traiter un clic est dans
 * le `customId` et la base, donc les boutons survivent aux redémarrages.
 */
export class DiscordService {
  readonly #client = new Client({ intents: [GatewayIntentBits.Guilds] })
  readonly #commands = new Map<string, SlashCommand>()
  readonly #handlers = new Map<string, ComponentHandler>()
  #listening = false

  constructor(private readonly config: DiscordServiceConfig) {}

  get isReady(): boolean {
    return this.#client.isReady()
  }

  register(commands: SlashCommand[], handlers: ComponentHandler[]) {
    for (const command of commands) this.#commands.set(command.name, command)
    for (const handler of handlers) this.#handlers.set(`${handler.kind}:${handler.prefix}`, handler)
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
        await this.config.reporter.report('Enregistrement des commandes slash', error)
      }
    })
    this.#client.on(Events.InteractionCreate, (interaction) => {
      this.dispatch(interaction).catch((error) =>
        this.config.logger.error({ err: error }, 'interaction non traitée')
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
    const body: RESTPostAPIChatInputApplicationCommandsJSONBody[] = [
      ...this.#commands.values(),
    ].map((command) => ({
      name: command.name,
      description: command.description,
      options: (command.options ?? []).map(toApiOption),
    }))
    const rest = new REST({ version: '10' }).setToken(this.config.token.release())
    await rest.put(Routes.applicationGuildCommands(applicationId, this.config.guildId), { body })
    this.config.logger.info({ count: body.length }, 'commandes slash enregistrées')
  }

  private async dispatch(interaction: Interaction) {
    if (interaction.isAutocomplete()) return this.onAutocomplete(interaction)
    if (!interaction.isRepliable()) return

    if (interaction.user.id !== this.config.ownerId) {
      this.config.logger.warn(
        { userId: interaction.user.id },
        'interaction refusée (non propriétaire)'
      )
      await interaction.reply({ ...renderMessage(FORBIDDEN), flags: MessageFlags.Ephemeral })
      return
    }

    if (interaction.isChatInputCommand()) return this.onCommand(interaction)
    if (interaction.isButton() || interaction.isStringSelectMenu()) {
      return this.onComponent(interaction, interaction.isButton() ? 'button' : 'select')
    }
    if (interaction.isModalSubmit()) return this.onModal(interaction)
  }

  private async onCommand(interaction: ChatInputCommandInteraction) {
    const command = this.#commands.get(interaction.commandName)
    if (!command) return
    await interaction.deferReply(command.ephemeral ? { flags: MessageFlags.Ephemeral } : {})
    const options: Record<string, string | number | undefined> = {}
    for (const option of command.options ?? []) {
      const value = interaction.options.get(option.name)?.value
      options[option.name] = typeof value === 'boolean' ? String(value) : value
    }
    try {
      const result = await command.handle({ user: toUser(interaction.user.id), options })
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
      await this.config.reporter.report(`Commande /${command.name}`, error)
      await interaction.editReply(renderMessage(FAILURE)).catch(() => {})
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
      await this.config.reporter.report(`Interaction ${handler.kind} « ${handler.prefix} »`, error)
      const failure = { ...renderMessage(FAILURE), flags: MessageFlags.Ephemeral as const }
      if (interaction.deferred || interaction.replied) {
        await interaction.followUp(failure).catch(() => {})
      } else {
        await interaction.reply(failure).catch(() => {})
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
          await interaction.editReply(renderMessage(result.message))
        }
        return
      case 'modal':
        throw new Error('Un modal ne peut pas suivre une réponse différée (defer: none requis)')
    }
  }

  private async onAutocomplete(interaction: AutocompleteInteraction) {
    if (interaction.user.id !== this.config.ownerId) return interaction.respond([])
    const command = this.#commands.get(interaction.commandName)
    const focused = interaction.options.getFocused(true)
    if (!command?.autocomplete) return interaction.respond([])
    try {
      const choices = await command.autocomplete(focused.name, String(focused.value))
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

function toUser(id: string): InteractionUser {
  return { id, mention: `<@${id}>` }
}

function toApiOption(option: CommandOption) {
  return {
    type: OPTION_TYPES[option.type],
    name: option.name,
    description: option.description,
    required: option.required ?? false,
    autocomplete: option.autocomplete,
    min_value: option.minValue,
    max_length: option.maxLength,
  }
}
