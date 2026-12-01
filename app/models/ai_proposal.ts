import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'
import type { EmbedField } from '#types/messages'

export const PROPOSAL_STATUSES = ['pending', 'applied', 'cancelled', 'expired', 'failed'] as const
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number]

/** Statuts finaux : la proposition ne peut plus être appliquée. */
export type ProposalDecision = Exclude<ProposalStatus, 'pending'>

/**
 * Résultat enregistré après décision : succès (`summary`, lien) ou erreur.
 */
export interface ProposalResult {
  title?: string
  summary?: string
  url?: string
  error?: string
  /** Champs ajoutés à la carte. */
  fields?: EmbedField[]
  /** Données propres au type (ex. identifiant Firefly créé). */
  data?: Record<string, unknown>
}

const json = <T>() => ({
  prepare: (value: T | null) =>
    value === null || value === undefined ? null : JSON.stringify(value),
  consume: (value: string | null) => (value ? (JSON.parse(value) as T) : null),
})

/**
 * Proposition d'action IA (table `ai_proposals`). `kind` est une chaîne
 * validée par le registre des types (`#features/proposals/registry`).
 */
export default class AiProposal extends BaseModel {
  static table = 'ai_proposals'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare kind: string

  @column({
    prepare: (value: unknown) => JSON.stringify(value),
    consume: (value: string) => JSON.parse(value) as unknown,
  })
  declare payload: unknown

  @column()
  declare status: ProposalStatus

  @column()
  declare threadId: string | null

  @column()
  declare channelId: string

  @column()
  declare messageId: string | null

  @column()
  declare createdBy: string

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime()
  declare expiresAt: DateTime

  @column()
  declare decidedBy: string | null

  @column.dateTime()
  declare decidedAt: DateTime | null

  @column(json<ProposalResult>())
  declare result: ProposalResult | null

  @column({ consume: (value) => Boolean(value) })
  declare reported: boolean
}
