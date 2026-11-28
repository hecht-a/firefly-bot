import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

export type AlertStatus = 'pending' | 'handled' | 'ignored'

export default class AlertMessage extends BaseModel {
  static table = 'alert_messages'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare journalId: string

  @column()
  declare groupId: string

  @column()
  declare channelId: string

  @column()
  declare messageId: string

  /** Libellé au moment de l'alerte (pré-remplissage du modal de règle). */
  @column()
  declare description: string | null

  @column()
  declare budgetName: string | null

  @column()
  declare status: AlertStatus

  @column()
  declare handledBy: string | null

  @column()
  declare resolution: string | null

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  /**
   * Passe l'alerte de `pending` à un statut final de façon atomique :
   * renvoie `false` si une autre interaction l'a déjà traitée (double clic).
   */
  static async claim(
    journalId: string,
    status: Exclude<AlertStatus, 'pending'>,
    handledBy: string,
    resolution: string
  ): Promise<boolean> {
    const affected = await this.query()
      .where('journal_id', journalId)
      .where('status', 'pending')
      .update({
        status,
        handled_by: handledBy,
        resolution,
        updated_at: DateTime.now().toSQL(),
      })
    return Number(Array.isArray(affected) ? affected[0] : affected) > 0
  }

  /**
   * Remet une alerte en attente (action Firefly échouée après le claim).
   */
  static async release(journalId: string): Promise<void> {
    await this.query()
      .where('journal_id', journalId)
      .update({ status: 'pending', handled_by: null, resolution: null })
  }
}
