import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

export type SeenOutcome = 'alerted' | 'clean' | 'large'

export default class SeenJournal extends BaseModel {
  static table = 'seen_journals'

  @column({ isPrimary: true })
  declare journalId: string

  @column()
  declare groupId: string

  @column()
  declare outcome: SeenOutcome

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime
}
