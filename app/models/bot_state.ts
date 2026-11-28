import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/**
 * Stockage clé/valeur pour les petites données persistantes du bot.
 */
export default class BotState extends BaseModel {
  static table = 'bot_states'

  @column({ isPrimary: true })
  declare key: string

  @column()
  declare value: string

  @column.dateTime({ autoCreate: true, autoUpdate: true })
  declare updatedAt: DateTime

  static async read(key: string): Promise<string | null> {
    const row = await this.find(key)
    return row?.value ?? null
  }

  static async write(key: string, value: string): Promise<void> {
    await this.updateOrCreate({ key }, { value })
  }
}
