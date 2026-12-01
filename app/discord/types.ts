import type { InteractionResult } from '#types/messages'

/**
 * Contrat entre la gateway Discord et les fonctionnalités : aucun type
 * discord.js ici, pour garder les gestionnaires testables.
 */

export interface InteractionUser {
  id: string
  /** Mention affichable (`<@123>`). */
  mention: string
}

/**
 * Niveau d'accès requis :
 *  - `actor` : admin, ou membre ayant le rôle autorisé (`/config role`)
 *  - `admin` : propriétaire du bot ou membre avec « Gérer le serveur »
 */
export type AccessLevel = 'actor' | 'admin'

/**
 * Contexte d'un bouton, d'une liste déroulante ou d'un modal.
 *
 * `customId` = `<prefix>:<arg1>:<arg2>…` ; `args` contient les arguments.
 */
export interface ComponentContext {
  user: InteractionUser
  customId: string
  args: string[]
  /** Valeurs choisies (liste déroulante). */
  values: string[]
  /** Champs saisis (modal), par `customId` de champ. */
  fields: Record<string, string>
  /** Message d'origine (absent pour un modal ouvert depuis une commande). */
  message: { channelId: string; messageId: string } | null
}

/**
 * Accusé de réception envoyé à Discord avant le traitement (fenêtre de 3 s) :
 *  - `update` : le message d'origine sera édité (bouton, liste)
 *  - `reply` : réponse éphémère différée
 *  - `none` : réponse immédiate (obligatoire pour ouvrir un modal)
 */
export type DeferMode = 'update' | 'reply' | 'none'

export interface ComponentHandler {
  /** Premier segment du `customId`, ex. `budget`. */
  prefix: string
  kind: 'button' | 'select' | 'modal'
  defer: DeferMode
  /** Défaut : `actor`. */
  access?: AccessLevel
  handle(ctx: ComponentContext): Promise<InteractionResult>
}

/*
 * Descriptions, libellés des choix et noms français des commandes viennent de
 * `resources/lang/<langue>/commands.json` (voir #discord/command_localization) :
 * `commands.<commande>.description`, `….options.<option>.description`,
 * `….subcommands.<sous-commande>.description`. Une `description` écrite ici
 * ne sert que de repli si la clé anglaise manque.
 */

export interface CommandOption {
  /** Nom par défaut (anglais), celui reçu dans `CommandContext.options`. */
  name: string
  description?: string
  /** `channel` et `role` renvoient l'identifiant ; `boolean` renvoie 'true' / 'false'. */
  type: 'string' | 'number' | 'integer' | 'boolean' | 'channel' | 'role'
  required?: boolean
  autocomplete?: boolean
  minValue?: number
  maxLength?: number
  /**
   * Valeurs proposées (25 max) ; incompatible avec `autocomplete`. Le libellé
   * traduit est `….options.<option>.choices.<valeur>`, `name` sinon.
   */
  choices?: { name: string; value: string }[]
}

export interface SubcommandDefinition {
  name: string
  description?: string
  options?: CommandOption[]
}

export interface CommandContext {
  user: InteractionUser
  /** Sous-commande choisie (`/config channel` → `channel`). */
  subcommand?: string
  options: Record<string, string | number | undefined>
  /** Salon où la commande a été lancée (absent hors serveur ou salon inconnu). */
  channel?: CommandChannel
}

/**
 * Échanges avec un fil Discord, sans type discord.js. Les messages partent
 * sans notification (`allowed_mentions` vide).
 */
export interface ConversationIO {
  send(text: string): Promise<void>
  /** Indicateur « en train d'écrire » (environ 10 s). */
  sendTyping(): Promise<void>
  /** Réaction sur le message reçu (sans effet hors message). */
  react(emoji: string): Promise<void>
}

export interface OpenedThread {
  id: string
  url: string
  io: ConversationIO
}

export interface CommandChannel {
  id: string
  /** Ouvre un fil public dans ce salon ; absent si le salon n'en accepte pas. */
  openThread?: (name: string) => Promise<OpenedThread>
}

/**
 * Message posté dans un fil, tel que la gateway le reçoit.
 */
export interface ThreadMessage {
  threadId: string
  authorId: string
  authorIsBot: boolean
  /** Niveau d'accès de l'auteur (même règle que les commandes). */
  access: AccessLevel | 'none'
  /** Contenu ; vide si Discord ne le fournit pas (intent Message Content absent). */
  content: string
  /** Le message mentionne le bot. */
  mentionsBot: boolean
  botUserId: string
  /** Intent Message Content activé (`DISCORD_MESSAGE_CONTENT`). */
  messageContent: boolean
}

/**
 * Gestionnaire des messages postés dans les fils (`Events.MessageCreate`).
 */
export interface ThreadMessageHandler {
  handle(message: ThreadMessage, io: ConversationIO): Promise<void>
}

export interface AutocompleteChoice {
  name: string
  value: string
}

export interface SlashCommand {
  name: string
  description?: string
  options?: CommandOption[]
  /** Sous-commandes (exclusif avec `options`). */
  subcommands?: SubcommandDefinition[]
  /** Réponse visible seulement par l'utilisateur. */
  ephemeral?: boolean
  /** Défaut : `actor`. Les commandes `admin` sont masquées aux autres membres. */
  access?: AccessLevel
  handle(ctx: CommandContext): Promise<InteractionResult>
  autocomplete?(option: string, value: string, subcommand?: string): Promise<AutocompleteChoice[]>
}

/**
 * Construit un `customId` borné à 100 caractères (limite Discord).
 */
export function customId(prefix: string, ...args: (string | number)[]): string {
  const id = [prefix, ...args].join(':')
  if (id.length > 100) throw new Error(`customId trop long (${id.length}) : ${prefix}`)
  return id
}
