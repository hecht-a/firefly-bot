import { DateTime } from 'luxon'
import { BaseModel, column } from '@adonisjs/lucid/orm'

/** Notes conservées au plus (les plus anciennes sont supprimées). */
export const MAX_NOTES = 50
/** Notes jointes aux nouvelles questions et au bilan mensuel. */
export const RECENT_NOTES = 10
/** Longueur maximale d'une note. */
export const NOTE_MAX_CHARS = 200

/**
 * Mémoire de `/advice` : notes résumées d'une conversation close (conseil
 * donné, décision prise), effacées par `/advice forget`.
 */
export default class AdviceNote extends BaseModel {
  static table = 'advice_notes'

  @column({ isPrimary: true })
  declare id: number

  @column()
  declare threadId: string

  @column()
  declare content: string

  @column.dateTime({ autoCreate: true })
  declare createdAt: DateTime

  /**
   * Les `limit` dernières notes, de la plus ancienne à la plus récente.
   */
  static async recent(limit: number = RECENT_NOTES): Promise<AdviceNote[]> {
    const rows = await this.query().orderBy('id', 'desc').limit(limit)
    return rows.reverse()
  }

  /**
   * Bloc texte des dernières notes (contexte de l'IA), `(none)` sans note.
   */
  static async memoryContext(limit: number = RECENT_NOTES): Promise<string> {
    const notes = await this.recent(limit)
    if (!notes.length) return '(none)'
    return notes.map((n) => `- ${n.createdAt.toISODate()}: ${n.content}`).join('\n')
  }

  /**
   * Supprime les notes au-delà des `MAX_NOTES` plus récentes.
   */
  static async prune(max: number = MAX_NOTES): Promise<void> {
    const kept = await this.query().select('id').orderBy('id', 'desc').limit(max)
    if (kept.length < max) return
    await this.query()
      .whereNotIn(
        'id',
        kept.map((n) => n.id)
      )
      .delete()
  }
}
