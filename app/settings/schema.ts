import { RAW_PREFIXES } from '#lib/merchant'

/**
 * Réglages métier du bot, modifiables à chaud (`/config`) et stockés en base.
 *
 * L'infrastructure et les secrets (tokens, URL Firefly, serveur Discord)
 * restent en variables d'environnement (`start/env.ts`).
 */

export const LOCALES = ['fr', 'en'] as const
export type Locale = (typeof LOCALES)[number]

export const SCHEDULED_TASKS = ['check', 'triage', 'monthlyReport', 'consentReminder'] as const
export type ScheduledTask = (typeof SCHEDULED_TASKS)[number]

export interface BotSettings {
  locale: Locale
  /** Devise d'affichage des montants (code ISO 4217). */
  currency: string
  channels: { finances: string | null; reports: string | null; logs: string | null }
  /** Seuil des grosses dépenses. */
  alertThreshold: number
  /** Comptes d'actif comptés comme épargne dans le rapport mensuel. */
  savingsAccounts: string[]
  /** Compte d'actif débité par `/depense`. */
  checkingAccount: string | null
  /** Expiration du consentement bancaire (AAAA-MM-JJ), `null` = pas de rappel. */
  consentExpires: string | null
  /** Groupes de règles Firefly utilisés par le bot. */
  ruleGroups: { labels: string; budgets: string; categories: string }
  /** Rôle Discord autorisé à agir (budgets, règles, /depense) ; `null` = admins seulement. */
  actorRoleId: string | null
  /** Planning (expressions cron, fuseau TZ). */
  schedule: Record<ScheduledTask, string>
  /** Débuts des libellés bruts de la banque (opérations à renommer). */
  bankRawPrefixes: string[]
}

export type SettingKey = keyof BotSettings

/**
 * Valeurs par défaut, sans dépendance à l'environnement.
 */
export const DEFAULT_SETTINGS: BotSettings = {
  locale: 'fr',
  currency: 'EUR',
  channels: { finances: null, reports: null, logs: null },
  alertThreshold: 100,
  savingsAccounts: [],
  checkingAccount: null,
  consentExpires: null,
  ruleGroups: { labels: 'Libellés', budgets: 'Budgets', categories: 'Catégories' },
  actorRoleId: null,
  schedule: {
    check: '7 * * * *',
    triage: '12 10 * * 0',
    monthlyReport: '40 8 1 * *',
    consentReminder: '0 9 * * *',
  },
  bankRawPrefixes: [...RAW_PREFIXES],
}

const SNOWFLAKE = /^\d{17,20}$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const CRON_FIELD = /^[\d*,/-]+$/

/**
 * Erreur de validation d'un réglage, message destiné à l'utilisateur.
 */
export class InvalidSettingError extends Error {
  constructor(
    readonly key: SettingKey,
    readonly reason: string
  ) {
    super(`${key} : ${reason}`)
    this.name = 'InvalidSettingError'
  }
}

function fail(key: SettingKey, reason: string): never {
  throw new InvalidSettingError(key, reason)
}

function snowflakeOrNull(key: SettingKey, value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !SNOWFLAKE.test(value)) fail(key, 'identifiant Discord attendu')
  return value
}

function stringList(key: SettingKey, value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v.trim()))
    fail(key, 'liste de textes attendue')
  return [...new Set((value as string[]).map((v) => v.trim()))]
}

/**
 * Expression cron à 5 champs (minute heure jour mois jour-de-semaine).
 */
export function isValidCron(expression: string): boolean {
  const fields = expression.trim().split(/\s+/)
  return fields.length === 5 && fields.every((f) => CRON_FIELD.test(f))
}

/**
 * Valide et normalise la valeur d'un réglage. Lève InvalidSettingError.
 */
export function validateSetting<K extends SettingKey>(key: K, value: unknown): BotSettings[K] {
  switch (key) {
    case 'locale':
      if (!LOCALES.includes(value as Locale)) fail(key, `valeurs possibles : ${LOCALES.join(', ')}`)
      return value as BotSettings[K]
    case 'currency':
      if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value))
        fail(key, 'code ISO à 3 lettres attendu (EUR)')
      return value as BotSettings[K]
    case 'channels': {
      const v = value as Record<string, unknown>
      if (!v || typeof v !== 'object') fail(key, 'objet attendu')
      return {
        finances: snowflakeOrNull(key, v.finances ?? null),
        reports: snowflakeOrNull(key, v.reports ?? null),
        logs: snowflakeOrNull(key, v.logs ?? null),
      } as BotSettings[K]
    }
    case 'alertThreshold':
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
        fail(key, 'montant positif attendu')
      return value as BotSettings[K]
    case 'savingsAccounts':
    case 'bankRawPrefixes':
      return stringList(key, value) as BotSettings[K]
    case 'checkingAccount':
      if (value !== null && (typeof value !== 'string' || !value.trim()))
        fail(key, 'nom de compte attendu')
      return (value === null ? null : (value as string).trim()) as BotSettings[K]
    case 'consentExpires':
      if (
        value !== null &&
        (typeof value !== 'string' || !ISO_DATE.test(value) || Number.isNaN(Date.parse(value)))
      )
        fail(key, 'date AAAA-MM-JJ attendue')
      return value as BotSettings[K]
    case 'ruleGroups': {
      const v = value as Record<string, unknown>
      const names = ['labels', 'budgets', 'categories'] as const
      if (!v || names.some((n) => typeof v[n] !== 'string' || !(v[n] as string).trim()))
        fail(key, 'noms des groupes labels, budgets, categories attendus')
      return Object.fromEntries(names.map((n) => [n, (v[n] as string).trim()])) as BotSettings[K]
    }
    case 'actorRoleId':
      return snowflakeOrNull(key, value) as BotSettings[K]
    case 'schedule': {
      const v = value as Record<string, unknown>
      if (
        !v ||
        SCHEDULED_TASKS.some((t) => typeof v[t] !== 'string' || !isValidCron(v[t] as string))
      )
        fail(key, 'expression cron à 5 champs attendue pour chaque tâche')
      return Object.fromEntries(
        SCHEDULED_TASKS.map((t) => [t, (v[t] as string).trim()])
      ) as BotSettings[K]
    }
  }
  return fail(key, 'réglage inconnu')
}
