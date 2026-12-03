import { DateTime } from 'luxon'
import type Anthropic from '@anthropic-ai/sdk'
import { BaseModel, column } from '@adonisjs/lucid/orm'

export type AdviceThreadStatus = 'open' | 'closed'

/**
 * Conversation `/advice` menée dans un fil Discord. `messages` garde
 * l'historique complet de l'API (blocs de raisonnement compris) tant que le
 * fil est ouvert ; à la clôture, seules les notes résumées restent.
 */
export default class AdviceThread extends BaseModel {
  static table = 'advice_threads'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare threadId: string

  @column()
  declare channelId: string

  @column()
  declare userId: string

  @column()
  declare status: AdviceThreadStatus

  @column()
  declare exchanges: number

  @column({
    prepare: (value: Anthropic.Beta.BetaMessageParam[]) => JSON.stringify(value ?? []),
    consume: (value: string | null) =>
      value ? (JSON.parse(value) as Anthropic.Beta.BetaMessageParam[]) : [],
  })
  declare messages: Anthropic.Beta.BetaMessageParam[]

  @column({ consume: (value) => Boolean(value) })
  declare closedNoticeSent: boolean

  /** Version des consignes et outils à l'ouverture (`PROMPT_VERSION`). */
  @column()
  declare promptVersion: string | null

  @column.dateTime()
  declare lastActivityAt: DateTime

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime()
  declare closedAt: DateTime | null
}
