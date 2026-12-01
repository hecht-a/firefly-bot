import { inject } from '@adonisjs/core'
import { DateTime } from 'luxon'
import { budgetUrl } from '#config/bot'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog, type NamedRef } from '#services/firefly_catalog'
import type { Translator } from '#lib/i18n'
import { currentMonth, isValidMonth, monthPeriod } from '#lib/period'
import {
  asObject,
  checkLimitAmount,
  knownBudget,
  optionalText,
  stillBudget,
} from '#features/proposals/checks'
import {
  ProposalInvalidError,
  type ProposalOutcome,
  type ProposalPreview,
  type ProposalType,
} from '#features/proposals/types'

/*
 * A5 — régler la limite d'un budget pour le mois courant ou le suivant :
 * la limite couvrant exactement ce mois est mise à jour, sinon créée.
 */

export interface CurrentLimit {
  id: string
  amount: number
}

export interface BudgetLimitPayload {
  budget: NamedRef
  amount: number
  month: string
  /** Limite existante du mois, lue à la proposition. */
  current: CurrentLimit | null
}

/** Mois suivant `AAAA-MM`. */
export function nextMonth(month: string): string {
  const [year, m] = month.split('-').map(Number)
  return new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 7)
}

function checkMonth(value: string | undefined, now: Date = new Date()): string {
  const current = currentMonth(now)
  const month = value ?? current
  if (!isValidMonth(month) || (month !== current && month !== nextMonth(current))) {
    throw new ProposalInvalidError('proposals.budget_limit.invalid.month')
  }
  return month
}

@inject()
export default class BudgetLimitProposal implements ProposalType<BudgetLimitPayload> {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog
  ) {}

  async validate(raw: unknown): Promise<BudgetLimitPayload> {
    const input = asObject(raw)
    const budgetName = optionalText(input, 'budget')
    if (!budgetName) throw new ProposalInvalidError('proposals.budget_limit.invalid.budget')
    const budget = await knownBudget(this.catalog, budgetName)
    const amount = checkLimitAmount(input.amount)
    const month = checkMonth(optionalText(input, 'month'))
    const current = await this.currentLimit(budget.id, month)
    if (current && current.amount === amount) {
      throw new ProposalInvalidError('proposals.budget_limit.invalid.unchanged', {
        amount,
      })
    }
    return { budget, amount, month, current }
  }

  /** Budget toujours là, mois toujours courant ou suivant, limite actuelle relue. */
  async revalidate(payload: BudgetLimitPayload): Promise<BudgetLimitPayload> {
    await this.catalog.invalidate()
    await stillBudget(this.catalog, payload.budget)
    checkLimitAmount(payload.amount)
    checkMonth(payload.month)
    return { ...payload, current: await this.currentLimit(payload.budget.id, payload.month) }
  }

  preview(p: BudgetLimitPayload, tr: Translator): ProposalPreview {
    return {
      title: tr.t('proposals.budget_limit.title', { name: p.budget.name }),
      fields: [
        { name: tr.t('proposals.budget_limit.budget'), value: p.budget.name, inline: true },
        { name: tr.t('proposals.budget_limit.month'), value: tr.month(p.month), inline: true },
        {
          name: tr.t('proposals.budget_limit.change'),
          value: `${p.current ? tr.money(p.current.amount) : tr.t('proposals.none')} → ${tr.money(p.amount)}`,
          inline: true,
        },
      ],
    }
  }

  summary(p: BudgetLimitPayload, tr: Translator): string {
    return tr.t('proposals.budget_limit.summary', {
      name: p.budget.name,
      amount: tr.money(p.amount),
      month: tr.month(p.month),
    })
  }

  async apply(p: BudgetLimitPayload, tr: Translator): Promise<ProposalOutcome> {
    const amount = p.amount.toFixed(2)
    if (p.current) {
      await this.firefly.updateBudgetLimit(p.budget.id, p.current.id, {
        amount,
        fire_webhooks: false,
      })
    } else {
      await this.firefly.createBudgetLimit(p.budget.id, {
        ...monthPeriod(p.month),
        amount,
        fire_webhooks: false,
      })
    }
    return {
      summary: this.summary(p, tr),
      url: budgetUrl(p.budget.id),
      data: { budgetId: p.budget.id, limitId: p.current?.id ?? null, updated: Boolean(p.current) },
    }
  }

  /** Limite couvrant exactement le mois (du 1er au dernier jour), sinon `null`. */
  private async currentLimit(budgetId: string, month: string): Promise<CurrentLimit | null> {
    const period = monthPeriod(month)
    const limits = await this.firefly.listBudgetLimits(budgetId, period)
    const exact = limits.find(
      (l) =>
        localDate(l.attributes.start) === period.start && localDate(l.attributes.end) === period.end
    )
    return exact ? { id: exact.id, amount: Number.parseFloat(exact.attributes.amount) || 0 } : null
  }
}

/**
 * Date locale (fuseau TZ) d'un horodatage Firefly : selon la version, une
 * borne de limite peut revenir en UTC (`2026-11-30T23:00:00Z` pour le 1er
 * décembre à Paris) ; comparer le préfixe créerait une seconde limite.
 */
function localDate(value: string): string {
  const parsed = DateTime.fromISO(value)
  return parsed.isValid ? parsed.toLocal().toISODate()! : value.slice(0, 10)
}
