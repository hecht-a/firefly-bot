import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'
import { insertIfAbsent } from '#models/budget_alert'

export type BillAlertKind = 'price_changed' | 'missing'

export default class BillAlert extends BaseModel {
  static table = 'bill_alerts'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare billId: string

  @column()
  declare kind: BillAlertKind

  @column()
  declare reference: string

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  /**
   * Enregistre l'alerte ; `false` si elle avait déjà été envoyée.
   */
  static async record(billId: string, kind: BillAlertKind, reference: string): Promise<boolean> {
    return insertIfAbsent(this, { billId, kind, reference })
  }
}
