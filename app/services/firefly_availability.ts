import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'

const KEY = 'firefly_status'

export type FireflyStatus = 'up' | 'down'

/**
 * État « Firefly joignable » partagé entre les process (serveur, worker,
 * `docker exec … node ace`) via SQLite.
 *
 * `transition()` est atomique : un seul process obtient le passage de `up` à
 * `down` (ou l'inverse) et poste le message correspondant dans #firefly-logs.
 */
export async function transition(to: FireflyStatus): Promise<boolean> {
  const now = DateTime.now().toSQL()
  await db
    .table('bot_states')
    .insert({ key: KEY, value: 'up', updated_at: now })
    .onConflict('key')
    .ignore()
  const affected = await db
    .from('bot_states')
    .where('key', KEY)
    .whereNot('value', to)
    .update({ value: to, updated_at: now })
  return Number(Array.isArray(affected) ? affected[0] : affected) > 0
}
