import { inject } from '@adonisjs/core'
import { budgetUrl } from '#config/bot'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import type { Translator } from '#lib/i18n'
import { currentMonth, monthPeriod } from '#lib/period'
import { asObject, checkLimitAmount, checkName, sameName } from '#features/proposals/checks'
import {
  ProposalInvalidError,
  type ProposalOutcome,
  type ProposalPreview,
  type ProposalType,
} from '#features/proposals/types'

/*
 * A4 — créer un budget, avec en option la limite du mois courant.
 */

export interface BudgetPayload {
  name: string
  monthlyLimit: number | null
}

@inject()
export default class BudgetProposal implements ProposalType<BudgetPayload> {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog
  ) {}

  async validate(raw: unknown): Promise<BudgetPayload> {
    const input = asObject(raw)
    const name = checkName(input.name)
    const monthlyLimit =
      input.monthly_limit === undefined || input.monthly_limit === null
        ? null
        : checkLimitAmount(input.monthly_limit)
    await this.ensureNew(name)
    return { name, monthlyLimit }
  }

  async revalidate(payload: BudgetPayload): Promise<BudgetPayload> {
    checkName(payload.name)
    if (payload.monthlyLimit !== null) checkLimitAmount(payload.monthlyLimit)
    await this.ensureNew(payload.name)
    return payload
  }

  preview(p: BudgetPayload, tr: Translator): ProposalPreview {
    return {
      title: tr.t('proposals.budget.title', { name: p.name }),
      fields: [
        { name: tr.t('proposals.budget.name'), value: p.name, inline: true },
        {
          name: tr.t('proposals.budget.limit', { month: tr.month(currentMonth()) }),
          value: p.monthlyLimit === null ? tr.t('proposals.none') : tr.money(p.monthlyLimit),
          inline: true,
        },
      ],
    }
  }

  summary(p: BudgetPayload, tr: Translator): string {
    return p.monthlyLimit === null
      ? tr.t('proposals.budget.summary', { name: p.name })
      : tr.t('proposals.budget.summaryLimit', { name: p.name, amount: tr.money(p.monthlyLimit) })
  }

  async apply(p: BudgetPayload, tr: Translator): Promise<ProposalOutcome> {
    const budget = await this.firefly.createBudget({
      name: p.name,
      active: true,
      fire_webhooks: false,
    })
    await this.catalog.invalidate()
    if (p.monthlyLimit !== null) {
      await this.firefly.createBudgetLimit(budget.id, {
        ...monthPeriod(currentMonth()),
        amount: p.monthlyLimit.toFixed(2),
        fire_webhooks: false,
      })
    }
    return {
      summary: this.summary(p, tr),
      url: budgetUrl(budget.id),
      data: { budgetId: budget.id },
    }
  }

  /** Aucun budget du même nom, actif ou non (casse ignorée). */
  private async ensureNew(name: string): Promise<void> {
    const existing = (await this.firefly.listBudgets()).find((b) =>
      sameName(b.attributes.name, name)
    )
    if (existing) {
      throw new ProposalInvalidError('proposals.budget.invalid.exists', {
        name: existing.attributes.name,
      })
    }
  }
}
