import { inject } from '@adonisjs/core'
import app from '@adonisjs/core/services/app'
import type Anthropic from '@anthropic-ai/sdk'
import Goals from '#features/goals'
import MonthlyReport from '#features/monthly_report'
import { BudgetStatusService } from '#services/budget_status'
import { FireflyClient } from '#services/firefly_client'
import { redact } from '#services/ai/redact'
import { clip } from '#lib/format'
import type { Translator } from '#lib/i18n'
import { addDays, currentMonth, daysBetween, isValidMonth, monthPeriod, today } from '#lib/period'
import {
  TRANSACTION_TYPES,
  filterTransactions,
  isValidIsoDate,
  type TransactionSearch,
  type TransactionTypeFilter,
} from '#lib/transaction_search'
import type { Transaction } from '#types/firefly'

export { filterTransactions, isValidIsoDate, type TransactionSearch } from '#lib/transaction_search'

/*
 * Outils de lecture de `/advice` (U2), en lecture seule sur Firefly (les
 * outils de proposition sont dans `#features/advice_proposal_tools`). Les entrées
 * viennent du modèle : elles sont validées ici. Les sorties sont du JSON
 * compact, libellés passés par `redact()`, tailles plafonnées.
 */

/** Transactions renvoyées au plus par `search_transactions`. */
export const MAX_TRANSACTIONS = 100
/** Plage maximale de `search_transactions`, en jours. */
export const MAX_RANGE_DAYS = 366
const DESCRIPTION_MAX_CHARS = 80
/** Regroupements de `search_transactions` (totaux calculés par le bot). */
export const GROUP_BY = ['merchant', 'category', 'budget', 'month'] as const
export type GroupBy = (typeof GROUP_BY)[number]
/** Groupes renvoyés au plus. */
export const MAX_GROUPS = 50

/** Entrée refusée : renvoyée au modèle comme `tool_result` en erreur. */
export class ToolInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolInputError'
  }
}

export interface ToolOutput {
  content: string
  isError: boolean
}

const MONTH_SCHEMA = {
  type: 'string',
  pattern: '^\\d{4}-(0[1-9]|1[0-2])$',
  description: 'Month as YYYY-MM.',
} as const

/** Définitions envoyées à l'API : ordre et texte figés (cache, raisonnement conservé). */
export const ADVICE_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'get_budgets',
    description:
      "Budgets of a month with their limit, amount spent and remaining amount (limit - spent; null when the budget has no limit). Defaults to the current month, where 'spent' is up to today.",
    input_schema: {
      type: 'object',
      properties: {
        month: { ...MONTH_SCHEMA, description: 'Month as YYYY-MM (default: current month).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_transactions',
    description: `Transactions between two dates (inclusive, at most ${MAX_RANGE_DAYS} days apart), optionally filtered by type, budget, category or merchant (case-insensitive). Returns the count and total of all matches, and at most ${MAX_TRANSACTIONS} transactions (the largest ones when there are more, with truncated: true). With group_by, returns exact totals per group computed by the bot instead of the transactions: prefer it for sums, rankings and comparisons (where the money goes, top merchants, spending per month). Amounts are positive; the type tells the direction.`,
    input_schema: {
      type: 'object',
      properties: {
        start: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'First day, YYYY-MM-DD.',
        },
        end: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Last day, YYYY-MM-DD.',
        },
        type: {
          type: 'string',
          enum: [...TRANSACTION_TYPES],
          description:
            'withdrawal (expenses), deposit (income) or all (default, includes transfers).',
        },
        budget: { type: 'string', description: 'Exact budget name.' },
        category: { type: 'string', description: 'Exact category name.' },
        merchant: {
          type: 'string',
          description:
            'Merchant name or keyword, matched against the merchant and the description.',
        },
        group_by: {
          type: 'string',
          enum: [...GROUP_BY],
          description: `Return totals per merchant, category, budget or month (largest first, at most ${MAX_GROUPS} groups) instead of transactions.`,
        },
      },
      required: ['start', 'end'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_balances',
    description: 'Active asset accounts (checking, savings) with their current balance.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_subscriptions',
    description:
      'Active subscriptions and recurring bills: expected amount range, frequency and next expected payment date.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_month_report',
    description:
      'Monthly report of a month: income, expenses (with change versus the previous month), net savings and savings rate, spending per budget and per category, top merchants.',
    input_schema: {
      type: 'object',
      properties: { month: MONTH_SCHEMA },
      required: ['month'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_goals',
    description:
      "The user's goals (monthly savings, dated project, spending cap, free text) with their progress this month, computed by the bot.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_piggy_banks',
    description:
      'Active piggy banks (savings targets in Firefly): target amount, amount saved so far, target date and savings account.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

/* ------------------------------------------------------------------ */
/* Validation des entrées                                               */
/* ------------------------------------------------------------------ */

type Input = Record<string, unknown>

function asInput(value: unknown): Input {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ToolInputError('input must be an object')
  }
  return value as Input
}

function optionalString(input: Input, key: string): string | undefined {
  const value = input[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new ToolInputError(`${key} must be a string`)
  return value.trim() || undefined
}

function requiredDate(input: Input, key: string): string {
  const value = optionalString(input, key)
  if (!value || !isValidIsoDate(value)) throw new ToolInputError(`${key} must be a date YYYY-MM-DD`)
  return value
}

function monthInput(input: Input, required: boolean): string {
  const value = optionalString(input, 'month')
  if (!value) {
    if (required) throw new ToolInputError('month is required (YYYY-MM)')
    return currentMonth()
  }
  if (!isValidMonth(value)) throw new ToolInputError('month must be YYYY-MM')
  return value
}

/**
 * Entrée de `search_transactions` validée. Lève ToolInputError.
 */
export function parseTransactionSearch(raw: unknown): TransactionSearch {
  const input = asInput(raw)
  const start = requiredDate(input, 'start')
  const end = requiredDate(input, 'end')
  if (end < start) throw new ToolInputError('end must not be before start')
  if (daysBetween(start, end) > MAX_RANGE_DAYS) {
    throw new ToolInputError(`range too long: at most ${MAX_RANGE_DAYS} days`)
  }
  const type = optionalString(input, 'type') ?? 'all'
  if (!TRANSACTION_TYPES.includes(type as TransactionTypeFilter)) {
    throw new ToolInputError('type must be withdrawal, deposit or all')
  }
  return {
    start,
    end,
    type: type as TransactionTypeFilter,
    budget: optionalString(input, 'budget'),
    category: optionalString(input, 'category'),
    merchant: optionalString(input, 'merchant'),
  }
}

/**
 * Regroupement demandé à `search_transactions` (absent : lignes détaillées).
 */
export function parseGroupBy(raw: unknown): GroupBy | undefined {
  const value = optionalString(asInput(raw), 'group_by')
  if (value === undefined) return undefined
  if (!GROUP_BY.includes(value as GroupBy)) {
    throw new ToolInputError('group_by must be merchant, category, budget or month')
  }
  return value as GroupBy
}

/* ------------------------------------------------------------------ */
/* Filtres et mise en forme (fonctions pures)                          */
/* ------------------------------------------------------------------ */

const amountOf = (t: Transaction) => Math.abs(Number.parseFloat(t.amount) || 0)
const round2 = (value: number) => Math.round(value * 100) / 100
/**
 * Résultat compact : comptes et total sur toutes les correspondances, au plus
 * `MAX_TRANSACTIONS` lignes (les plus grosses), triées par date.
 */
export function transactionsResult(matches: Transaction[]) {
  const kept = [...matches]
    .sort((a, b) => amountOf(b) - amountOf(a))
    .slice(0, MAX_TRANSACTIONS)
    .sort((a, b) => a.date.localeCompare(b.date))
  return {
    count: matches.length,
    total: round2(matches.reduce((sum, t) => sum + amountOf(t), 0)),
    truncated: matches.length > kept.length,
    transactions: kept.map((t) => ({
      date: t.date.slice(0, 10),
      type: t.type,
      amount: round2(amountOf(t)),
      description: redact(clip(t.description, DESCRIPTION_MAX_CHARS)),
      merchant: redact((t.type === 'deposit' ? t.source_name : t.destination_name) ?? '-'),
      budget: t.budget_name ? redact(t.budget_name) : null,
      category: t.category_name ? redact(t.category_name) : null,
    })),
  }
}

const counterpartyOf = (t: Transaction) =>
  (t.type === 'deposit' ? t.source_name : t.destination_name) ?? '-'

const GROUP_KEYS: Record<GroupBy, (t: Transaction) => string> = {
  merchant: counterpartyOf,
  category: (t) => t.category_name ?? '(none)',
  budget: (t) => t.budget_name ?? '(none)',
  month: (t) => t.date.slice(0, 7),
}

/**
 * Totaux par groupe, calculés par le bot : le modèle n'additionne rien
 * lui-même (plus fiable) et lit quelques lignes au lieu de 100 (moins cher).
 */
export function groupedResult(matches: Transaction[], groupBy: GroupBy) {
  const groups = new Map<string, { count: number; total: number }>()
  for (const t of matches) {
    const key = GROUP_KEYS[groupBy](t)
    const group = groups.get(key) ?? { count: 0, total: 0 }
    group.count += 1
    group.total += amountOf(t)
    groups.set(key, group)
  }
  const sorted = [...groups.entries()].sort((a, b) =>
    groupBy === 'month' ? a[0].localeCompare(b[0]) : b[1].total - a[1].total
  )
  return {
    count: matches.length,
    total: round2(matches.reduce((sum, t) => sum + amountOf(t), 0)),
    group_by: groupBy,
    truncated: sorted.length > MAX_GROUPS,
    groups: sorted.slice(0, MAX_GROUPS).map(([key, g]) => ({
      [groupBy]: redact(key),
      count: g.count,
      total: round2(g.total),
    })),
  }
}

/* ------------------------------------------------------------------ */
/* Exécution                                                            */
/* ------------------------------------------------------------------ */

@inject()
export default class AdviceTools {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly budgets: BudgetStatusService
  ) {}

  /**
   * Exécute un outil. N'échoue jamais : entrée invalide, outil inconnu ou
   * Firefly en panne → résultat en erreur, que le modèle peut prendre en compte.
   */
  async run(name: string, input: unknown, tr: Translator): Promise<ToolOutput> {
    try {
      const result = await this.dispatch(name, input, tr)
      return { content: JSON.stringify({ currency: tr.currency, ...result }), isError: false }
    } catch (error) {
      const message =
        error instanceof ToolInputError
          ? `invalid input: ${error.message}`
          : 'data source unavailable, try again later or answer without this data'
      return { content: message, isError: true }
    }
  }

  private async dispatch(name: string, raw: unknown, tr: Translator): Promise<object> {
    const input = asInput(raw ?? {})
    switch (name) {
      case 'get_budgets':
        return this.getBudgets(monthInput(input, false))
      case 'search_transactions':
        return this.searchTransactions(parseTransactionSearch(input), parseGroupBy(input))
      case 'get_balances':
        return this.getBalances()
      case 'get_subscriptions':
        return this.getSubscriptions()
      case 'get_month_report':
        return this.getMonthReport(monthInput(input, true), tr)
      case 'get_goals': {
        // Résolu à l'exécution : goals importe monthly_report (cycle d'imports).
        const goals = await app.container.make(Goals)
        return { goals: redact(await goals.goalsContext(tr)) }
      }
      case 'get_piggy_banks':
        return this.getPiggyBanks()
      default:
        throw new ToolInputError(`unknown tool ${name}`)
    }
  }

  private async getBudgets(month: string) {
    const statuses = await this.budgets.compute(monthPeriod(month))
    return {
      month,
      budgets: statuses.map((b) => ({
        name: redact(b.name),
        limit: b.limit > 0 ? round2(b.limit) : null,
        spent: round2(b.spent),
        remaining: b.limit > 0 ? round2(b.limit - b.spent) : null,
      })),
    }
  }

  private async searchTransactions(search: TransactionSearch, groupBy?: GroupBy) {
    const all = await this.firefly.listTransactions({
      type: search.type,
      start: search.start,
      end: search.end,
    })
    const matches = filterTransactions(all, search)
    return groupBy ? groupedResult(matches, groupBy) : transactionsResult(matches)
  }

  private async getBalances() {
    const accounts = await this.firefly.listAccounts('asset')
    return {
      accounts: accounts
        .filter((a) => a.attributes.active)
        .map((a) => ({
          name: redact(a.attributes.name),
          balance: round2(Number.parseFloat(a.attributes.current_balance) || 0),
        })),
    }
  }

  private async getSubscriptions() {
    const now = today()
    const bills = await this.firefly.listBills({ start: now, end: addDays(now, 365) })
    return {
      subscriptions: bills
        .filter((b) => b.attributes.active)
        .map(({ attributes: b }) => ({
          name: redact(b.name),
          amount_min: round2(Number.parseFloat(b.amount_min) || 0),
          amount_max: round2(Number.parseFloat(b.amount_max) || 0),
          frequency: b.skip > 0 ? `${b.repeat_freq} (every ${b.skip + 1})` : b.repeat_freq,
          next_expected: (b.next_expected_match ?? b.pay_dates?.[0] ?? null)?.slice(0, 10) ?? null,
        })),
    }
  }

  private async getPiggyBanks() {
    const piggyBanks = await this.firefly.listPiggyBanks()
    const amount = (value: string | null | undefined) =>
      value === null || value === undefined ? null : round2(Number.parseFloat(value) || 0)
    return {
      piggy_banks: piggyBanks
        .filter((p) => p.attributes.active !== false)
        .map(({ attributes: p }) => ({
          name: redact(p.name),
          target_amount: amount(p.target_amount),
          saved: amount(p.current_amount) ?? 0,
          target_date: p.target_date?.slice(0, 10) ?? null,
          accounts: (p.accounts ?? []).map((a) => redact(a.name ?? '-')),
        })),
    }
  }

  private async getMonthReport(month: string, tr: Translator) {
    // Résolu à l'exécution : monthly_report importe ai_report, qui importe goals.
    const report = await (await app.container.make(MonthlyReport)).compute(month, tr)
    const lines = (rows: { name: string; amount: number; delta: string }[]) =>
      rows.map((r) => ({ name: redact(r.name), amount: round2(r.amount), change: r.delta.trim() }))
    return {
      month,
      income: round2(report.income),
      expenses: round2(report.expenses),
      expenses_change: report.expensesDelta.trim(),
      net_savings: round2(report.savings),
      savings_rate_percent: report.savingsRate,
      balance: round2(report.balance),
      budgets: lines(report.budgets),
      categories: lines(report.categories),
      top_merchants: report.topExpenses.map((r) => ({
        name: redact(r.name),
        amount: round2(r.amount),
      })),
    }
  }
}
