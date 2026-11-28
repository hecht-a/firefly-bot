/*
|--------------------------------------------------------------------------
| Variables d'environnement
|--------------------------------------------------------------------------
|
| Validées au démarrage : une variable manquante ou invalide arrête le bot
| avec un message explicite.
|
*/

import { Env } from '@adonisjs/core/env'

/**
 * Identifiant Discord (snowflake) : 17 à 20 chiffres.
 */
function snowflake(key: string, value?: string): string {
  if (!value || !/^\d{17,20}$/.test(value)) {
    throw new Error(`${key} doit être un identifiant Discord (17 à 20 chiffres)`)
  }
  return value
}

/**
 * Date au format AAAA-MM-JJ.
 */
function isoDate(key: string, value?: string): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
    throw new Error(`${key} doit être une date au format AAAA-MM-JJ`)
  }
  return value
}

export default await Env.create(new URL('../', import.meta.url), {
  // Node
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const),
  TZ: Env.schema.string(),

  // App
  APP_KEY: Env.schema.secret(),
  APP_URL: Env.schema.string({ format: 'url', tld: false }),

  // Base SQLite (chemin du fichier, relatif à la racine de l'app)
  DB_PATH: Env.schema.string(),

  // Discord
  DISCORD_TOKEN: Env.schema.secret(),
  DISCORD_GUILD_ID: snowflake,
  DISCORD_OWNER_ID: snowflake,
  CHANNEL_FINANCES: snowflake,
  CHANNEL_REPORTS: snowflake,
  CHANNEL_LOGS: snowflake,

  // Firefly III
  FIREFLY_URL: Env.schema.string({ format: 'url', tld: false }),
  FIREFLY_PUBLIC_URL: Env.schema.string({ format: 'url', tld: false }),
  FIREFLY_TOKEN: Env.schema.secret(),
  FIREFLY_WEBHOOK_SECRET: Env.schema.secret.optional(),
  FIREFLY_WEBHOOK_URL: Env.schema.string.optional({ format: 'url', tld: false }),

  // Métier
  ALERT_THRESHOLD: Env.schema.number(),
  SAVINGS_ACCOUNTS: Env.schema.string(),
  CONSENT_EXPIRES: isoDate,
  CHECKING_ACCOUNT: Env.schema.string.optional(),
})
