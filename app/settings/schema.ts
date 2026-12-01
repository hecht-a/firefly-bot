import { CronExpressionParser } from 'cron-parser'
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
  /** Compte d'actif débité par `/expense`. */
  checkingAccount: string | null
  /** Expiration du consentement bancaire (AAAA-MM-JJ), `null` = pas de rappel. */
  consentExpires: string | null
  /** Groupes de règles Firefly utilisés par le bot. */
  ruleGroups: { labels: string; budgets: string; categories: string }
  /** Rôle Discord autorisé à agir (budgets, règles, /expense) ; `null` = admins seulement. */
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
 * Motifs de refus d'un réglage ; message traduit `config.errors.<code>`
 * (resources/lang), affiché par `/config`.
 */
export type InvalidSettingCode =
  | 'locale'
  | 'currency'
  | 'object'
  | 'snowflake'
  | 'stringList'
  | 'positiveAmount'
  | 'accountName'
  | 'isoDate'
  | 'ruleGroups'
  | 'cron'
  | 'everyone'
  | 'unknown'

/**
 * Erreur de validation d'un réglage.
 */
export class InvalidSettingError extends Error {
  constructor(
    readonly key: SettingKey,
    readonly code: InvalidSettingCode,
    readonly params: Record<string, string> = {}
  ) {
    super(`${key} : réglage invalide (${code})`)
    this.name = 'InvalidSettingError'
  }
}

function fail(key: SettingKey, code: InvalidSettingCode, params?: Record<string, string>): never {
  throw new InvalidSettingError(key, code, params)
}

function snowflakeOrNull(key: SettingKey, value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !SNOWFLAKE.test(value)) fail(key, 'snowflake')
  return value
}

function stringList(key: SettingKey, value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !v.trim()))
    fail(key, 'stringList')
  return [...new Set((value as string[]).map((v) => v.trim()))]
}

/**
 * Expression cron à 5 champs (minute heure jour mois jour-de-semaine).
 */
export function isValidCron(expression: string): boolean {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5 || !fields.every((f) => CRON_FIELD.test(f))) return false
  // Même parseur que le planificateur (@adonisjs/queue) : rejette 99 * * * *,
  // */0, 0 9 31 2 *… qui feraient échouer l'enregistrement du planning.
  try {
    CronExpressionParser.parse(expression.trim()).next()
    return true
  } catch {
    return false
  }
}

/**
 * Valide et normalise la valeur d'un réglage. Lève InvalidSettingError.
 */
export function validateSetting<K extends SettingKey>(key: K, value: unknown): BotSettings[K] {
  switch (key) {
    case 'locale':
      if (!LOCALES.includes(value as Locale)) fail(key, 'locale', { values: LOCALES.join(', ') })
      return value as BotSettings[K]
    case 'currency':
      if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) fail(key, 'currency')
      return value as BotSettings[K]
    case 'channels': {
      const v = value as Record<string, unknown>
      if (!v || typeof v !== 'object') fail(key, 'object')
      return {
        finances: snowflakeOrNull(key, v.finances ?? null),
        reports: snowflakeOrNull(key, v.reports ?? null),
        logs: snowflakeOrNull(key, v.logs ?? null),
      } as BotSettings[K]
    }
    case 'alertThreshold':
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
        fail(key, 'positiveAmount')
      return value as BotSettings[K]
    case 'savingsAccounts':
    case 'bankRawPrefixes':
      return stringList(key, value) as BotSettings[K]
    case 'checkingAccount':
      if (value !== null && (typeof value !== 'string' || !value.trim())) fail(key, 'accountName')
      return (value === null ? null : (value as string).trim()) as BotSettings[K]
    case 'consentExpires':
      if (
        value !== null &&
        (typeof value !== 'string' || !ISO_DATE.test(value) || Number.isNaN(Date.parse(value)))
      )
        fail(key, 'isoDate')
      return value as BotSettings[K]
    case 'ruleGroups': {
      const v = value as Record<string, unknown>
      const names = ['labels', 'budgets', 'categories'] as const
      if (!v || names.some((n) => typeof v[n] !== 'string' || !(v[n] as string).trim()))
        fail(key, 'ruleGroups')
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
        fail(key, 'cron')
      return Object.fromEntries(
        SCHEDULED_TASKS.map((t) => [t, (v[t] as string).trim()])
      ) as BotSettings[K]
    }
  }
  return fail(key, 'unknown')
}
