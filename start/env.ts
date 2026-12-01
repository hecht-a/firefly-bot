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
 * URL http(s). Le validateur `format: 'url'` d'AdonisJS refuse les noms
 * d'hôte avec un underscore, or les conteneurs Docker en ont souvent
 * (`http://firefly_iii_core:8080`) : on s'appuie sur le parseur WHATWG.
 */
function httpUrl(key: string, value?: string): string {
  let parsed: URL | null = null
  try {
    parsed = value ? new URL(value) : null
  } catch {
    parsed = null
  }
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`${key} doit être une URL http(s), par exemple http://firefly_iii_core:8080`)
  }
  return value!
}

function optionalHttpUrl(key: string, value?: string): string | undefined {
  return value ? httpUrl(key, value) : undefined
}

/**
 * Date au format AAAA-MM-JJ.
 */
function optionalSnowflake(key: string, value?: string): string | undefined {
  return value ? snowflake(key, value) : undefined
}

function optionalIsoDate(key: string, value?: string): string | undefined {
  return value ? isoDate(key, value) : undefined
}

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
  APP_URL: httpUrl,

  // Base SQLite (chemin du fichier, relatif à la racine de l'app)
  DB_PATH: Env.schema.string(),

  // Discord
  DISCORD_TOKEN: Env.schema.secret(),
  DISCORD_GUILD_ID: snowflake,
  DISCORD_OWNER_ID: snowflake,
  // Salons : valeurs initiales, ensuite modifiables avec /config
  CHANNEL_FINANCES: optionalSnowflake,
  CHANNEL_REPORTS: optionalSnowflake,
  CHANNEL_LOGS: optionalSnowflake,
  // Intent privilégié Message Content : à activer aussi dans le portail
  // Discord, sinon la connexion échoue. Sans lui, /advice ne lit dans ses
  // fils que les messages qui mentionnent le bot.
  DISCORD_MESSAGE_CONTENT: Env.schema.boolean.optional(),

  // Firefly III
  FIREFLY_URL: httpUrl,
  FIREFLY_PUBLIC_URL: httpUrl,
  FIREFLY_TOKEN: Env.schema.secret(),
  FIREFLY_WEBHOOK_SECRET: Env.schema.secret.optional(),
  FIREFLY_WEBHOOK_URL: optionalHttpUrl,

  // Métier : valeurs initiales seulement, reprises en base au premier
  // démarrage puis modifiables à chaud avec /config.
  ALERT_THRESHOLD: Env.schema.number.optional(),
  SAVINGS_ACCOUNTS: Env.schema.string.optional(),
  CONSENT_EXPIRES: optionalIsoDate,
  CHECKING_ACCOUNT: Env.schema.string.optional(),

  // Data importer (import forcé via /import) : sans secret, la commande est désactivée
  IMPORTER_URL: optionalHttpUrl,
  IMPORTER_SECRET: Env.schema.secret.optional(),
  IMPORTER_DIRECTORY: Env.schema.string.optional(),

  // Conseils IA (Claude) : sans clé, toutes les fonctions IA sont désactivées
  ANTHROPIC_API_KEY: Env.schema.secret.optional(),
})
