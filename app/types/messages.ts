/**
 * Messages indépendants de discord.js.
 *
 * Les fonctionnalités (`app/features`) produisent ces structures ; seul
 * `app/discord` les convertit en objets discord.js. Cela garde la logique
 * métier testable sans client Discord.
 */

export type ChannelKey = 'finances' | 'reports' | 'logs'

/** Couleurs des embeds par type de message. */
export const Colors = {
  info: 0x3b82f6,
  pending: 0x6366f1,
  success: 0x22c55e,
  warning: 0xf59e0b,
  danger: 0xef4444,
  neutral: 0x9ca3af,
  report: 0x8b5cf6,
  error: 0xb91c1c,
} as const

export interface EmbedField {
  name: string
  value: string
  inline?: boolean
}

export interface Embed {
  title?: string
  description?: string
  url?: string
  color?: number
  fields?: EmbedField[]
  footer?: string
  timestamp?: string
  /** Nom d'un fichier joint au message, affiché comme image de l'embed. */
  image?: string
}

/** Fichier joint (ex. graphique PNG). */
export interface FileAttachment {
  name: string
  data: Buffer
}

export type ButtonStyle = 'primary' | 'secondary' | 'success' | 'danger'

export interface ActionButton {
  kind: 'button'
  customId: string
  label: string
  style?: ButtonStyle
  emoji?: string
  disabled?: boolean
}

export interface LinkButton {
  kind: 'link'
  url: string
  label: string
  emoji?: string
}

export interface SelectOption {
  label: string
  value: string
  description?: string
  emoji?: string
  default?: boolean
}

export interface SelectMenu {
  kind: 'select'
  customId: string
  placeholder?: string
  options: SelectOption[]
  disabled?: boolean
}

export type Component = ActionButton | LinkButton | SelectMenu

/** Une ligne de composants (max 5 boutons, ou 1 select). */
export type ComponentRow = Component[]

export interface Message {
  content?: string
  embeds: Embed[]
  components?: ComponentRow[]
  files?: FileAttachment[]
}

export interface OutgoingMessage extends Message {
  channel: ChannelKey
}

export interface TextInput {
  customId: string
  label: string
  value?: string
  placeholder?: string
  required?: boolean
  style?: 'short' | 'paragraph'
  maxLength?: number
}

export interface Modal {
  customId: string
  title: string
  inputs: TextInput[]
}

/**
 * Réponse d'un gestionnaire d'interaction :
 *  - `update` : remplace le message d'origine (embed édité, boutons désactivés)
 *  - `reply` : réponse visible seulement par l'utilisateur (éphémère) ou publique
 *  - `modal` : ouvre un formulaire
 */
export type InteractionResult =
  | { type: 'update'; message: Message }
  | {
      type: 'reply'
      message: Message
      ephemeral?: boolean
      /**
       * Appelé avec les identifiants du message une fois posté (réponse d'une
       * commande), ex. pour retrouver une carte de proposition à l'expiration.
       */
      onSent?: (ref: { channelId: string; messageId: string }) => Promise<void>
    }
  | { type: 'modal'; modal: Modal }
  | { type: 'none' }
