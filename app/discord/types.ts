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
  handle(ctx: ComponentContext): Promise<InteractionResult>
}

export interface CommandOption {
  name: string
  description: string
  type: 'string' | 'number' | 'integer'
  required?: boolean
  autocomplete?: boolean
  minValue?: number
  maxLength?: number
}

export interface CommandContext {
  user: InteractionUser
  options: Record<string, string | number | undefined>
}

export interface AutocompleteChoice {
  name: string
  value: string
}

export interface SlashCommand {
  name: string
  description: string
  options?: CommandOption[]
  /** Réponse visible seulement par l'utilisateur. */
  ephemeral?: boolean
  handle(ctx: CommandContext): Promise<InteractionResult>
  autocomplete?(option: string, value: string): Promise<AutocompleteChoice[]>
}

/**
 * Construit un `customId` borné à 100 caractères (limite Discord).
 */
export function customId(prefix: string, ...args: (string | number)[]): string {
  const id = [prefix, ...args].join(':')
  if (id.length > 100) throw new Error(`customId trop long (${id.length}) : ${prefix}`)
  return id
}
