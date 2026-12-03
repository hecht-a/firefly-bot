import Anthropic from '@anthropic-ai/sdk'
import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import type { Secret } from '@adonisjs/core/helpers'
import BotState from '#models/bot_state'
import { type Notifier } from '#discord/notifier'
import { type SettingsService } from '#services/settings_service'
import { costMicroUsd, type TokenUsage } from '#services/ai/pricing'
import { translator } from '#lib/i18n'
import { currentMonth } from '#lib/period'
import { Colors } from '#types/messages'
import type { AiModel, AiUsage } from '#settings/schema'

/** Modèles pour lesquels le repli serveur sur refus est proposé (`fallbacks: "default"`). */
const SERVER_FALLBACK_MODELS = new Set<string>(['claude-opus-5-5', 'claude-sonnet-5-5'])
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

export type AiUnavailableReason = 'noKey' | 'disabled' | 'budget'

/**
 * L'IA ne peut pas répondre : pas de clé, usage désactivé, ou plafond atteint.
 */
export class AiUnavailableError extends Error {
  constructor(readonly reason: AiUnavailableReason) {
    super(`IA indisponible : ${reason}`)
    this.name = 'AiUnavailableError'
  }
}

/**
 * Le modèle (et son éventuel repli) a refusé de répondre.
 */
export class AiRefusalError extends Error {
  constructor(readonly category: string | null) {
    super(`réponse refusée par le modèle (${category ?? 'sans catégorie'})`)
    this.name = 'AiRefusalError'
  }
}

export interface AiRequest {
  usage: AiUsage
  /** Consignes stables (mises en cache) : ne pas y mettre de donnée variable. */
  system: string
  messages: Anthropic.Beta.BetaMessageParam[]
  maxTokens?: number
  effort?: 'low' | 'medium' | 'high' | 'xhigh'
  tools?: Anthropic.Beta.BetaToolUnion[]
  /** Réponse JSON validée par un schéma (sorties structurées). */
  outputFormat?: Anthropic.Beta.BetaJSONOutputFormat
  /**
   * Remplace le modèle réglé pour l'usage (ex. résumé Haiku d'une conversation
   * `advice` réglée sur Opus). Activation et plafond restent ceux de l'usage.
   */
  model?: AiModel
  /**
   * Conversation qui s'allonge (boucle d'outils, fil) : met aussi en cache
   * l'historique, relu à 5 % du prix d'entrée au tour suivant. Inutile pour
   * un appel isolé (surcoût d'écriture sans relecture).
   */
  cacheConversation?: boolean
}

export interface UsageBreakdown {
  usage: AiUsage
  calls: number
  costMicroUsd: number
  /** Part de l'entrée lue en cache, de 0 à 1. */
  cacheReadShare: number
}

export interface AiClientConfig {
  apiKey?: Secret<string>
  settings: SettingsService
  notifier: Notifier
  /** Client injectable (tests). */
  client?: Pick<Anthropic, 'beta'>
}

/**
 * Accès à Claude pour les conseils IA : vérifie la clé, l'activation de
 * l'usage et le plafond mensuel avant chaque appel, puis enregistre la
 * consommation (table `ai_usage`) et prévient à 80 % / 100 % du plafond.
 */
export class AiClient {
  readonly #client: Pick<Anthropic, 'beta'> | null

  constructor(private readonly config: AiClientConfig) {
    const key = config.apiKey?.release()
    this.#client = config.client ?? (key ? new Anthropic({ apiKey: key }) : null)
  }

  get isConfigured(): boolean {
    return this.#client !== null
  }

  /**
   * L'usage peut-il appeler l'IA maintenant ? Lève AiUnavailableError sinon.
   */
  async ensureAvailable(usage: AiUsage): Promise<AiModel> {
    if (!this.#client) throw new AiUnavailableError('noKey')
    const ai = await this.config.settings.get('ai')
    if (!ai.enabled[usage]) throw new AiUnavailableError('disabled')
    if ((await this.monthSpendMicroUsd()) >= ai.monthlyBudgetUsd * 1_000_000)
      throw new AiUnavailableError('budget')
    return ai.models[usage]
  }

  async create(request: AiRequest): Promise<Anthropic.Beta.BetaMessage> {
    const configured = await this.ensureAvailable(request.usage)
    const model = request.model ?? configured
    const withFallback = SERVER_FALLBACK_MODELS.has(model)

    const response = await this.#client!.beta.messages.create({
      model,
      max_tokens: request.maxTokens ?? 16000,
      // Consignes stables en tête, mises en cache : les appels répétés coûtent moins.
      system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
      messages: request.messages,
      // Pensée adaptative : active par défaut sur ces modèles ; l'effort règle la profondeur.
      output_config: {
        effort: request.effort ?? 'medium',
        ...(request.outputFormat ? { format: request.outputFormat } : {}),
      },
      ...(request.tools ? { tools: request.tools } : {}),
      // Cache automatique : le repère suit la fin de l'historique à chaque tour.
      ...(request.cacheConversation ? { cache_control: { type: 'ephemeral' as const } } : {}),
      ...(withFallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
    })

    await this.record(request.usage, response)
    if (response.stop_reason === 'refusal') {
      throw new AiRefusalError(response.stop_details?.category ?? null)
    }
    return response
  }

  /**
   * Texte de la réponse (blocs `text` concaténés).
   */
  static text(message: Anthropic.Beta.BetaMessage): string {
    return message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim()
  }

  /**
   * Dépense du mois en cours (ou d'un mois donné), en micro-dollars.
   */
  async monthSpendMicroUsd(month: string = currentMonth()): Promise<number> {
    const row = await db
      .from('ai_usage')
      .where('month', month)
      .sum('cost_micro_usd as total')
      .first()
    return Number(row?.total ?? 0)
  }

  /**
   * Détail du mois par usage : appels, coût et part de l'entrée lue en cache
   * (signe de santé du cache : une conversation bien cachée dépasse 80 %).
   */
  async monthBreakdown(month: string = currentMonth()): Promise<UsageBreakdown[]> {
    const rows = await db
      .from('ai_usage')
      .where('month', month)
      .groupBy('usage')
      .select('usage')
      .count('* as calls')
      .sum('cost_micro_usd as cost')
      .sum('input_tokens as input')
      .sum('cache_read_tokens as cache_read')
      .sum('cache_write_tokens as cache_write')
    return rows
      .map((row) => {
        const input = Number(row.input ?? 0)
        const cacheRead = Number(row.cache_read ?? 0)
        const cacheWrite = Number(row.cache_write ?? 0)
        const totalInput = input + cacheRead + cacheWrite
        return {
          usage: row.usage as AiUsage,
          calls: Number(row.calls ?? 0),
          costMicroUsd: Number(row.cost ?? 0),
          cacheReadShare: totalInput > 0 ? cacheRead / totalInput : 0,
        }
      })
      .sort((a, b) => b.costMicroUsd - a.costMicroUsd)
  }

  private async record(usage: AiUsage, response: Anthropic.Beta.BetaMessage): Promise<void> {
    const tokens: TokenUsage = {
      inputTokens: response.usage.input_tokens ?? 0,
      outputTokens: response.usage.output_tokens ?? 0,
      cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
    }
    const month = currentMonth()
    const before = await this.monthSpendMicroUsd(month)
    const cost = costMicroUsd(response.model, tokens)
    await db.table('ai_usage').insert({
      month,
      usage,
      model: response.model,
      input_tokens: tokens.inputTokens,
      output_tokens: tokens.outputTokens,
      cache_read_tokens: tokens.cacheReadTokens,
      cache_write_tokens: tokens.cacheWriteTokens,
      cost_micro_usd: cost,
      created_at: DateTime.now().toSQL(),
    })
    logger.debug({ usage, model: response.model, ...tokens, cost }, 'appel IA enregistré')
    await this.warnOnThresholds(month, before, before + cost)
  }

  /**
   * Un message par seuil (80 %, 100 %) et par mois dans #firefly-logs.
   */
  private async warnOnThresholds(month: string, before: number, after: number): Promise<void> {
    const budget = (await this.config.settings.get('ai')).monthlyBudgetUsd * 1_000_000
    if (budget <= 0) return
    for (const level of [80, 100] as const) {
      const limit = (budget * level) / 100
      if (before >= limit || after < limit) continue
      const key = `ai_budget_${level}:${month}`
      if (await BotState.read(key)) continue
      await BotState.write(key, String(after))
      const tr = await translator()
      await this.config.notifier.log({
        embeds: [
          {
            title: tr.t(`ai.budget.title${level}`),
            description: tr.t(`ai.budget.description${level}`, {
              spent: (after / 1_000_000).toFixed(2),
              budget: (budget / 1_000_000).toFixed(2),
            }),
            color: level === 100 ? Colors.danger : Colors.warning,
          },
        ],
      })
    }
  }
}
