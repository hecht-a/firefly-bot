import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import env from '#start/env'
import {
  DEFAULT_SETTINGS,
  validateSetting,
  withAiDefaults,
  type BotSettings,
  type SettingKey,
} from '#settings/schema'

/** Durée du cache en mémoire : le serveur et le worker voient un changement en quelques secondes. */
const CACHE_MS = 5_000

/**
 * Réglages lus depuis l'environnement, pour la toute première initialisation
 * (reprise de la configuration d'avant `/config`). Les variables absentes
 * gardent la valeur par défaut.
 */
export function settingsFromEnv(): Partial<BotSettings> {
  const seed: Partial<BotSettings> = {}
  const channels = {
    finances: env.get('CHANNEL_FINANCES') ?? null,
    reports: env.get('CHANNEL_REPORTS') ?? null,
    logs: env.get('CHANNEL_LOGS') ?? null,
  }
  if (channels.finances || channels.reports || channels.logs) seed.channels = channels
  const threshold = env.get('ALERT_THRESHOLD')
  if (threshold !== undefined) seed.alertThreshold = threshold
  const savings = env.get('SAVINGS_ACCOUNTS')
  if (savings)
    seed.savingsAccounts = savings
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  const checking = env.get('CHECKING_ACCOUNT')
  if (checking) seed.checkingAccount = checking
  const consent = env.get('CONSENT_EXPIRES')
  if (consent) seed.consentExpires = consent
  return seed
}

/**
 * Réglages métier en base (table `settings`), avec valeurs par défaut.
 */
export class SettingsService {
  #cache: { value: BotSettings; at: number } | null = null

  /**
   * Réglages complets (défauts + valeurs enregistrées).
   */
  async all(): Promise<BotSettings> {
    if (this.#cache && Date.now() - this.#cache.at < CACHE_MS) return this.#cache.value
    const rows = await db.from('settings').select('key', 'value')
    const stored: Partial<Record<SettingKey, unknown>> = {}
    for (const row of rows as { key: SettingKey; value: string }[]) {
      try {
        stored[row.key] = JSON.parse(row.value)
      } catch {
        // Valeur illisible : on garde le défaut.
      }
    }
    // Objet IA fusionné clé par clé : un nouvel usage reçoit sa valeur par défaut.
    if (stored.ai !== undefined) stored.ai = withAiDefaults(stored.ai)
    const value = { ...DEFAULT_SETTINGS, ...stored } as BotSettings
    this.#cache = { value, at: Date.now() }
    return value
  }

  async get<K extends SettingKey>(key: K): Promise<BotSettings[K]> {
    return (await this.all())[key]
  }

  /**
   * Valide puis enregistre un réglage. Lève InvalidSettingError si invalide.
   */
  async set<K extends SettingKey>(
    key: K,
    value: unknown,
    updatedBy?: string
  ): Promise<BotSettings[K]> {
    const valid = validateSetting(key, value)
    await db
      .table('settings')
      .insert({
        key,
        value: JSON.stringify(valid),
        updated_by: updatedBy ?? null,
        updated_at: DateTime.now().toSQL(),
      })
      .onConflict('key')
      .merge()
    this.#cache = null
    return valid
  }

  /**
   * Première initialisation : enregistre les valeurs de l'environnement pour
   * les clés jamais configurées. Sans effet ensuite (idempotent).
   */
  async seed(values: Partial<BotSettings> = settingsFromEnv()): Promise<SettingKey[]> {
    const existing = new Set(
      ((await db.from('settings').select('key')) as { key: SettingKey }[]).map((r) => r.key)
    )
    const seeded: SettingKey[] = []
    for (const [key, value] of Object.entries(values) as [SettingKey, unknown][]) {
      if (existing.has(key)) continue
      let valid: unknown
      try {
        valid = validateSetting(key, value)
      } catch (error) {
        // Ancienne valeur d'environnement refusée (ex. ALERT_THRESHOLD=0) :
        // on garde le défaut plutôt que d'empêcher le démarrage.
        logger.warn({ err: error, key }, 'réglage initial ignoré, valeur par défaut conservée')
        continue
      }
      await db
        .table('settings')
        .insert({ key, value: JSON.stringify(valid), updated_at: DateTime.now().toSQL() })
        .onConflict('key')
        .ignore()
      seeded.push(key)
    }
    this.#cache = null
    return seeded
  }

  /** Vide le cache (tests). */
  invalidate() {
    this.#cache = null
  }
}
