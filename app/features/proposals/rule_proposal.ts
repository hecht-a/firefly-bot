import { inject } from '@adonisjs/core'
import { ruleUrl } from '#config/bot'
import { MissingRuleGroupError, RuleCreator } from '#features/rules'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog, type NamedRef } from '#services/firefly_catalog'
import { SettingsService } from '#services/settings_service'
import { redact } from '#services/ai/redact'
import { clip } from '#lib/format'
import type { Translator } from '#lib/i18n'
import { isRawDescription } from '#lib/merchant'
import { lastDays, type Period } from '#lib/period'
import {
  asObject,
  knownBudget,
  knownCategory,
  optionalText,
  stillBudget,
  stillCategory,
} from '#features/proposals/checks'
import {
  ProposalInvalidError,
  type ProposalOutcome,
  type ProposalPreview,
  type ProposalType,
} from '#features/proposals/types'

/*
 * A1 — créer une règle (renommage + budget), comme le modal « Créer une
 * règle ». Aperçu : retraits des 12 derniers mois dont le libellé contient le
 * mot-clé. Exécution : `RuleCreator.create`, appliquée sur 12 mois.
 */

export const RULE_LIMITS = {
  keywordMin: 3,
  /** Mot-clé utilisable dans un `customId` (`keywordForId`). */
  keywordMax: 90,
  /** Même borne que le modal « Créer une règle ». */
  nameMax: 60,
  /** Au-delà, la règle est jugée trop large. */
  maxMatches: 200,
  examples: 5,
  /** Fenêtre de l'aperçu et de l'application. */
  windowDays: 365,
} as const

const EXAMPLE_MAX_CHARS = 60

export interface RuleExample {
  date: string
  amount: number
  description: string
}

export interface RulePayload {
  merchantName: string
  keyword: string
  budget: NamedRef | null
  category: NamedRef | null
  /** Retraits des 12 derniers mois concernés, au moment de la proposition. */
  matches: number
  examples: RuleExample[]
  /** Libellé brut d'un retrait concerné (déclencheur `description_starts`). */
  rawDescription: string | null
}

/** Période de l'aperçu et de l'application (12 derniers mois). */
export function ruleWindow(now: Date = new Date()): Period {
  return lastDays(RULE_LIMITS.windowDays, now)
}

@inject()
export default class RuleProposal implements ProposalType<RulePayload> {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog,
    private readonly settings: SettingsService,
    private readonly creator: RuleCreator
  ) {}

  async validate(raw: unknown): Promise<RulePayload> {
    const input = asObject(raw)
    const merchantName = optionalText(input, 'merchant_name')
    if (!merchantName || merchantName.length > RULE_LIMITS.nameMax) {
      throw new ProposalInvalidError('proposals.rule.invalid.name', { max: RULE_LIMITS.nameMax })
    }
    const keyword = optionalText(input, 'keyword')?.replace(/\s+/g, ' ')
    if (
      !keyword ||
      keyword.length < RULE_LIMITS.keywordMin ||
      keyword.length > RULE_LIMITS.keywordMax
    ) {
      throw new ProposalInvalidError('proposals.rule.invalid.keyword', {
        min: RULE_LIMITS.keywordMin,
        max: RULE_LIMITS.keywordMax,
      })
    }
    const budgetName = optionalText(input, 'budget')
    const categoryName = optionalText(input, 'category')
    if (!budgetName && !categoryName) {
      throw new ProposalInvalidError('proposals.rule.invalid.nothing')
    }
    const budget = budgetName ? await knownBudget(this.catalog, budgetName) : null
    const category = categoryName ? await knownCategory(this.catalog, categoryName) : null
    await this.ensureNoRule(keyword)

    const preview = await this.matches(keyword)
    return { merchantName, keyword, budget, category, ...preview }
  }

  /** Budget, catégorie et groupe toujours là, et toujours pas de règle pour ce mot-clé. */
  async revalidate(payload: RulePayload): Promise<RulePayload> {
    await this.catalog.invalidate()
    await stillBudget(this.catalog, payload.budget)
    await stillCategory(this.catalog, payload.category)
    await this.ensureNoRule(payload.keyword)
    return payload
  }

  preview(p: RulePayload, tr: Translator): ProposalPreview {
    const none = tr.t('proposals.none')
    const examples = p.examples.length
      ? p.examples
          .map((e) => `${tr.date(e.date)} · ${tr.money(e.amount)} · ${e.description}`)
          .join('\n')
      : tr.t('proposals.rule.noExample')
    return {
      title: tr.t('proposals.rule.title', { name: p.merchantName }),
      description: tr.t('proposals.rule.description', {
        keyword: p.keyword,
        name: p.merchantName,
      }),
      fields: [
        { name: tr.t('proposals.rule.keyword'), value: p.keyword, inline: true },
        { name: tr.t('proposals.rule.budget'), value: p.budget?.name ?? none, inline: true },
        { name: tr.t('proposals.rule.category'), value: p.category?.name ?? none, inline: true },
        {
          name: tr.t('proposals.rule.matches', { days: RULE_LIMITS.windowDays }),
          value: String(p.matches),
          inline: true,
        },
        { name: tr.t('proposals.rule.examples'), value: clip(examples, 1024) },
      ],
    }
  }

  summary(p: RulePayload, tr: Translator): string {
    return tr.t('proposals.rule.summary', {
      name: p.merchantName,
      keyword: p.keyword,
      target: [p.budget?.name, p.category?.name].filter(Boolean).join(' / '),
    })
  }

  async apply(p: RulePayload, tr: Translator): Promise<ProposalOutcome> {
    try {
      const rules = await this.creator.create({
        cleanName: p.merchantName,
        keyword: p.keyword,
        budgetName: p.budget?.name,
        categoryName: p.category?.name,
        rawDescription: p.rawDescription ?? undefined,
        applyOn: ruleWindow(),
      })
      const state = (created: boolean) =>
        tr.t(created ? 'rules.summary.created' : 'rules.summary.existing')
      const lines = [
        tr.t('rules.summary.labels', {
          name: p.merchantName,
          category: p.category ? tr.t('rules.summary.category', { category: p.category.name }) : '',
          state: state(rules.labelsCreated),
        }),
      ]
      if (p.budget) {
        lines.push(
          tr.t('rules.summary.budget', {
            budget: p.budget.name,
            state: state(rules.budgetsCreated),
          })
        )
      }
      return {
        summary: this.summary(p, tr),
        url: ruleUrl(rules.labelsRuleId),
        fields: [{ name: tr.t('proposals.rule.result'), value: lines.join('\n') }],
        data: { labelsRuleId: rules.labelsRuleId, budgetsRuleId: rules.budgetsRuleId },
      }
    } catch (error) {
      if (error instanceof MissingRuleGroupError) {
        throw new ProposalInvalidError('rules.errors.missingGroup', { title: error.title })
      }
      throw error
    }
  }

  /**
   * Refus si une règle du groupe « Libellés » cherche déjà ce mot-clé
   * (`description_contains`, casse ignorée) : une seconde règle serait en
   * doublon, et l'existante a peut-être été ajustée à la main.
   */
  private async ensureNoRule(keyword: string): Promise<void> {
    const title = (await this.settings.get('ruleGroups')).labels
    const groupId = await this.catalog.ruleGroupId(title)
    if (!groupId) throw new ProposalInvalidError('rules.errors.missingGroup', { title })
    const wanted = keyword.toLowerCase()
    const existing = (await this.firefly.listRulesInGroup(groupId)).find((rule) =>
      (rule.attributes.triggers ?? []).some(
        (t) => t.type === 'description_contains' && t.value.trim().toLowerCase() === wanted
      )
    )
    if (existing) {
      throw new ProposalInvalidError('proposals.rule.invalid.exists', {
        keyword,
        title: existing.attributes.title,
      })
    }
  }

  /** Retraits des 12 derniers mois dont le libellé contient le mot-clé. */
  private async matches(
    keyword: string
  ): Promise<Pick<RulePayload, 'matches' | 'examples' | 'rawDescription'>> {
    const wanted = keyword.toLowerCase()
    const prefixes = await this.settings.get('bankRawPrefixes')
    const found = (await this.firefly.listTransactions({ type: 'withdrawal', ...ruleWindow() }))
      .filter((t) => t.description.toLowerCase().includes(wanted))
      .sort((a, b) => b.date.localeCompare(a.date))
    if (found.length > RULE_LIMITS.maxMatches) {
      throw new ProposalInvalidError('proposals.rule.invalid.tooBroad', {
        count: found.length,
        max: RULE_LIMITS.maxMatches,
      })
    }
    const raw = found.find((t) => isRawDescription(t.description, prefixes))
    return {
      matches: found.length,
      examples: found.slice(0, RULE_LIMITS.examples).map((t) => ({
        date: t.date.slice(0, 10),
        amount: Math.abs(Number.parseFloat(t.amount) || 0),
        description: redact(clip(t.description, EXAMPLE_MAX_CHARS)),
      })),
      rawDescription: raw?.description ?? null,
    }
  }
}
