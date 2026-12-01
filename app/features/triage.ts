import { inject } from '@adonisjs/core'
import { SettingsService } from '#services/settings_service'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { cardMerchant, isRawDescription } from '#lib/merchant'
import { lastDays } from '#lib/period'
import { triageMessage, type MerchantSuggestion } from '#embeds/triage'
import type { Transaction } from '#types/firefly'
import type { OutgoingMessage } from '#types/messages'
import { translator } from '#lib/i18n'
import GoalsWeekly from '#features/goals_weekly'

/** Fenêtre du récapitulatif. */
const TRIAGE_DAYS = 60
/** Fenêtre et seuil des commerçants récurrents. */
const SUGGESTION_DAYS = 120
const SUGGESTION_MIN_COUNT = 2
/** Fenêtre des dépenses envoyées avec le résumé des objectifs. */
const GOALS_WEEK_DAYS = 7

const UNKNOWN_DESTINATION = '(unknown destination)'
const UNKNOWN_SOURCE = '(unknown source)'

/**
 * F4 — tri hebdomadaire, repris de `firefly-notify.py triage` / `suggestions()`.
 */
@inject()
export default class Triage {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog,
    private readonly settings: SettingsService,
    private readonly goalsWeekly: GoalsWeekly
  ) {}

  async build(): Promise<OutgoingMessage> {
    const period = lastDays(TRIAGE_DAYS)
    const prefixes = await this.settings.get('bankRawPrefixes')
    const [withdrawals, deposits] = await Promise.all([
      this.firefly.listTransactions({ type: 'withdrawal', ...period }),
      this.firefly.listTransactions({ type: 'deposit', ...period }),
    ])
    const transactions = [...withdrawals, ...deposits]
    const tr = await translator()

    const message = triageMessage(
      {
        days: TRIAGE_DAYS,
        since: period.start,
        noBudget: transactions.filter((t) => t.type === 'withdrawal' && !t.budget_id),
        raw: transactions.filter((t) => isRawDescription(t.description, prefixes)),
        unknown: transactions.filter(
          (t) => t.destination_name === UNKNOWN_DESTINATION || t.source_name === UNKNOWN_SOURCE
        ),
        suggestions: await this.suggestions(),
      },
      tr
    )
    // Résumé des objectifs (dimanche) : seulement s'il existe au moins un objectif.
    const weekStart = lastDays(GOALS_WEEK_DAYS).start
    const goals = await this.goalsWeekly.embed(
      withdrawals.filter((t) => t.date.slice(0, 10) >= weekStart),
      tr
    )
    return goals ? { ...message, embeds: [...message.embeds, goals] } : message
  }

  /**
   * Commerçants carte récurrents (≥ 2 en 120 jours) non couverts par une règle.
   */
  async suggestions(): Promise<MerchantSuggestion[]> {
    const withdrawals = await this.firefly.listTransactions({
      type: 'withdrawal',
      ...lastDays(SUGGESTION_DAYS),
    })
    const covered = await this.coveredKeywords()
    return recurringMerchants(withdrawals).filter((s) => !covered.has(s.keyword.toLowerCase()))
  }

  /**
   * Mots-clés déjà couverts par une règle `description_contains` du groupe Libellés.
   */
  private async coveredKeywords(): Promise<Set<string>> {
    const { labels } = await this.settings.get('ruleGroups')
    const groupId = await this.catalog.ruleGroupId(labels)
    if (!groupId) return new Set()
    const rules = await this.firefly.listRulesInGroup(groupId)
    return new Set(
      rules.flatMap((rule) =>
        rule.attributes.triggers
          .filter((t) => t.type === 'description_contains')
          .map((t) => t.value.trim().toLowerCase())
      )
    )
  }
}

/**
 * Regroupe les paiements carte par commerçant, triés par nombre décroissant.
 */
export function recurringMerchants(
  withdrawals: Transaction[],
  minCount = SUGGESTION_MIN_COUNT
): MerchantSuggestion[] {
  const counts = new Map<string, MerchantSuggestion>()
  for (const t of withdrawals) {
    const keyword = cardMerchant(t.description)
    if (!keyword) continue
    const entry = counts.get(keyword) ?? { keyword, count: 0, total: 0 }
    entry.count++
    entry.total += Math.abs(Number.parseFloat(t.amount) || 0)
    counts.set(keyword, entry)
  }
  return [...counts.values()].filter((s) => s.count >= minCount).sort((a, b) => b.count - a.count)
}
