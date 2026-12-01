import { DateTime } from 'luxon'
import { inject } from '@adonisjs/core'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import botConfig from '#config/bot'
import ManualImport, { type ManualImportStatus } from '#models/manual_import'
import { FireflyClient } from '#services/firefly_client'
import { ErrorReporter } from '#services/error_reporter'
import { ImporterClient, ImporterError, ImporterTimeoutError } from '#services/importer_client'
import { Notifier } from '#discord/notifier'
import Check from '#features/check'
import { manualImportResultMessage } from '#embeds/manual_import'
import { lastDays, today } from '#lib/period'
import type { InteractionUser } from '#discord/types'
import { Colors, type InteractionResult } from '#types/messages'
import { translator, type Translator } from '#lib/i18n'

const MINUTE_MS = 60_000
/** Fenêtre relue après l'import pour compter les transactions créées. */
const CREATED_LOOKBACK_DAYS = 60

export interface QuotaLimits {
  maxPerDay: number
  minIntervalMinutes: number
  staleAfterMinutes: number
}

export interface QuotaEntry {
  status: ManualImportStatus
  startedAtMs: number
  day: string
}

export type QuotaDecision = { ok: true; usedToday: number } | { ok: false; reason: string }

/**
 * Peut-on lancer un import forcé maintenant ?
 *  - pas d'import en cours (sauf s'il est bloqué depuis `staleAfterMinutes`)
 *  - au moins `minIntervalMinutes` depuis le dernier
 *  - au plus `maxPerDay` dans la journée (jour local)
 */
export function checkQuota(
  entries: QuotaEntry[],
  nowMs: number,
  day: string,
  limits: QuotaLimits,
  tr: Translator
): QuotaDecision {
  const running = entries.find(
    (e) => e.status === 'running' && nowMs - e.startedAtMs < limits.staleAfterMinutes * MINUTE_MS
  )
  if (running) return { ok: false, reason: tr.t('imports.quota.running') }

  const last = Math.max(0, ...entries.map((e) => e.startedAtMs))
  const waitMs = last + limits.minIntervalMinutes * MINUTE_MS - nowMs
  if (last > 0 && waitMs > 0) {
    const minutes = Math.ceil(waitMs / MINUTE_MS)
    return {
      ok: false,
      reason: tr.t('imports.quota.tooSoon', { interval: limits.minIntervalMinutes, minutes }),
    }
  }

  const usedToday = entries.filter((e) => e.day === day).length
  if (usedToday >= limits.maxPerDay) {
    return {
      ok: false,
      reason: tr.t('imports.quota.daily', { max: limits.maxPerDay }),
    }
  }
  return { ok: true, usedToday }
}

/**
 * Import bancaire forcé depuis Discord (`/import`) : réservation sous quota
 * côté serveur, exécution par le worker (job), résultat dans #firefly-logs.
 */
@inject()
export default class ManualImportService {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly notifier: Notifier
  ) {}

  static isConfigured(): boolean {
    return Boolean(env.get('IMPORTER_SECRET')?.release())
  }

  /**
   * Réserve un créneau d'import ; renvoie l'ID à exécuter ou la raison du refus.
   */
  async reserve(
    user: InteractionUser
  ): Promise<{ id: number; usedToday: number } | { reason: string }> {
    const now = DateTime.now()
    const day = today()
    const tr = await translator()
    return db.transaction(async (trx) => {
      const recent = await ManualImport.query({ client: trx })
        .where('started_at', '>=', now.minus({ days: 1 }).toSQL()!)
        .orWhere('status', 'running')
      const decision = checkQuota(
        recent.map((r) => ({ status: r.status, startedAtMs: r.startedAt.toMillis(), day: r.day })),
        now.toMillis(),
        day,
        botConfig.importer,
        tr
      )
      if (!decision.ok) return { reason: decision.reason }

      const row = await ManualImport.create(
        { requestedBy: user.id, status: 'running', day, startedAt: now },
        { client: trx }
      )
      return { id: row.id, usedToday: decision.usedToday + 1 }
    })
  }

  /**
   * Exécuté par le worker. Ne relance jamais l'import (accès bancaire limité).
   */
  async execute(importId: number): Promise<void> {
    const row = await ManualImport.findOrFail(importId)
    if (row.status !== 'running') return

    let status: ManualImportStatus = 'success'
    let error: string | null = null
    try {
      const importer = await app.container.make(ImporterClient)
      await importer.autoImport()
    } catch (caught) {
      if (caught instanceof ImporterTimeoutError) {
        status = 'unknown'
        error = caught.message
      } else if (caught instanceof ImporterError) {
        status = 'failed'
        error = caught.message
      } else {
        status = 'failed'
        error = (await translator()).t('imports.manual.unexpectedError')
        const reporter = await app.container.make(ErrorReporter)
        await reporter.report('manualImport', caught)
      }
    }

    const created = status === 'success' ? await this.countCreatedSince(row.startedAt) : null
    row.merge({ status, error, createdCount: created, finishedAt: DateTime.now() })
    await row.save()

    await this.notifier.send(manualImportResultMessage(row, await translator()))

    // Comme après l'import du soir : alertes F1 à F3 sans attendre le passage horaire.
    if (created) {
      const check = await app.container.make(Check)
      await check.run()
    }
  }

  /**
   * Transactions créées dans Firefly depuis le début de l'import
   * (date de création du groupe, pas date d'opération). `null` si inconnu.
   */
  private async countCreatedSince(startedAt: DateTime): Promise<number | null> {
    try {
      const period = lastDays(CREATED_LOOKBACK_DAYS)
      const transactions = await this.firefly.listTransactions({ type: 'all', ...period })
      const since = startedAt.minus({ seconds: 5 }).toMillis()
      const groups = new Set(
        transactions
          .filter((t) => t.group_created_at && Date.parse(t.group_created_at) >= since)
          .map((t) => t.group_id)
      )
      return groups.size
    } catch {
      return null
    }
  }
}

/**
 * Réponse éphémère à `/import`.
 */
export function ephemeral(description: string, color: number = Colors.warning): InteractionResult {
  return { type: 'reply', ephemeral: true, message: { embeds: [{ description, color }] } }
}
