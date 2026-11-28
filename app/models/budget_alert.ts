import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

export default class BudgetAlert extends BaseModel {
  static table = 'budget_alerts'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare budgetId: string

  @column()
  declare month: string

  @column()
  declare level: number

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  /**
   * Enregistre le seuil ; `false` s'il avait déjà été signalé.
   */
  static async record(budgetId: string, month: string, level: number): Promise<boolean> {
    return insertIfAbsent(this, { budgetId, month, level })
  }
}

/**
 * Insertion idempotente : la contrainte d'unicité fait foi.
 */
export async function insertIfAbsent(
  model: typeof BaseModel,
  values: Record<string, unknown>
): Promise<boolean> {
  try {
    await model.create(values)
    return true
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) return false
    throw error
  }
}
