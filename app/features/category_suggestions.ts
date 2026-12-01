import { inject } from '@adonisjs/core'
import { FireflyClient } from '#services/firefly_client'
import { CategoryRepository } from '#services/category_repository'
import type { CategoriesConfig } from '#lib/categories'
import type { Transaction } from '#types/firefly'

export interface CounterpartUsage {
  /** Nom du compte (commerçant ou source de revenus). */
  name: string
  count: number
  total: number
  /** Budget le plus fréquent sur ses opérations (dépenses). */
  budget: string | null
  /** Catégorie suggérée : repli du budget, sinon première catégorie du budget. */
  suggestion: string | null
}

export interface SuggestionReport {
  merchants: CounterpartUsage[]
  sources: CounterpartUsage[]
  bills: string[]
}

/** Comptes génériques de Firefly, inutiles à classer. */
const IGNORED_ACCOUNTS = new Set(['(unknown destination)', '(unknown source)', '(cash)'])

/**
 * Regroupe par contrepartie les opérations encore sans catégorie dans Firefly,
 * hors comptes déjà rattachés à une catégorie dans la configuration
 * (une opération classée par un repli de budget n'est donc plus listée).
 */
export function unclassifiedCounterparts(
  transactions: Transaction[],
  side: 'destination' | 'source',
  config: CategoriesConfig
): CounterpartUsage[] {
  const mapped = new Set(
    config.categories
      .flatMap((c) => (side === 'destination' ? c.merchants : c.sources) ?? [])
      .map((name) => name.toLowerCase())
  )
  const usage = new Map<string, { count: number; total: number; budgets: Map<string, number> }>()
  for (const t of transactions) {
    const name = side === 'destination' ? t.destination_name : t.source_name
    if (t.category_id) continue
    if (!name || IGNORED_ACCOUNTS.has(name) || mapped.has(name.toLowerCase())) continue
    const entry = usage.get(name) ?? { count: 0, total: 0, budgets: new Map() }
    entry.count++
    entry.total += Math.abs(Number.parseFloat(t.amount) || 0)
    if (t.budget_name) entry.budgets.set(t.budget_name, (entry.budgets.get(t.budget_name) ?? 0) + 1)
    usage.set(name, entry)
  }
  return [...usage.entries()]
    .map(([name, e]) => {
      const budget = [...e.budgets.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
      return {
        name,
        count: e.count,
        total: Math.round(e.total * 100) / 100,
        budget,
        suggestion: suggestCategory(budget, side, config),
      }
    })
    .sort((a, b) => b.total - a.total)
}

function suggestCategory(
  budget: string | null,
  side: 'destination' | 'source',
  config: CategoriesConfig
): string | null {
  if (side === 'source') return null
  if (!budget) return null
  const ofBudget = config.categories.filter((c) => c.budget === budget)
  return (ofBudget.find((c) => c.fallback) ?? ofBudget[0])?.name ?? null
}

/**
 * Ce qui reste à classer (à rattacher avec `/category attach`).
 */
@inject()
export default class CategorySuggestions {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly repository: CategoryRepository
  ) {}

  async build(
    period: { start: string; end: string },
    override?: CategoriesConfig
  ): Promise<SuggestionReport> {
    const config = override ?? (await this.repository.load())
    const [withdrawals, deposits, bills] = await Promise.all([
      this.firefly.listTransactions({ type: 'withdrawal', ...period }),
      this.firefly.listTransactions({ type: 'deposit', ...period }),
      this.firefly.listBills(),
    ])
    const mappedBills = new Set(
      config.categories.flatMap((c) => c.bills ?? []).map((b) => b.toLowerCase())
    )
    return {
      merchants: unclassifiedCounterparts(withdrawals, 'destination', config),
      sources: unclassifiedCounterparts(deposits, 'source', config),
      bills: bills
        .filter((b) => b.attributes.active && !mappedBills.has(b.attributes.name.toLowerCase()))
        .map((b) => b.attributes.name),
    }
  }
}
