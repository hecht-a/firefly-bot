import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

export const GOAL_TYPES = ['savings', 'project', 'reduce', 'free'] as const
export type GoalType = (typeof GOAL_TYPES)[number]

export const GOAL_TARGET_KINDS = ['account', 'budget', 'category'] as const
export type GoalTargetKind = (typeof GOAL_TARGET_KINDS)[number]

/**
 * Objectif déclaré avec `/goal add` (épargne mensuelle, projet daté,
 * plafond de dépense ou texte libre).
 */
export default class Goal extends BaseModel {
  static table = 'goals'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare type: GoalType

  @column()
  declare label: string

  /** Montant mensuel (épargne, plafond) ou total (projet) ; `null` pour un objectif libre. */
  @column({ consume: (value) => (value === null || value === undefined ? null : Number(value)) })
  declare amount: number | null

  /** Nom du compte, du budget ou de la catégorie visé. */
  @column()
  declare target: string | null

  @column()
  declare targetKind: GoalTargetKind | null

  /** Échéance d'un projet (AAAA-MM-JJ). */
  @column()
  declare dueDate: string | null

  @column()
  declare createdBy: string

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}
