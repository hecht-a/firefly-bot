import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

export type ManualImportStatus = 'running' | 'success' | 'failed' | 'unknown'

export default class ManualImport extends BaseModel {
  static table = 'manual_imports'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare requestedBy: string

  @column()
  declare status: ManualImportStatus

  /** Jour local AAAA-MM-JJ (plafond journalier). */
  @column()
  declare day: string

  @column()
  declare createdCount: number | null

  @column()
  declare error: string | null

  @column.dateTime()
  declare startedAt: DateTime

  @column.dateTime()
  declare finishedAt: DateTime | null
}
