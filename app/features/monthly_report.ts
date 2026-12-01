import { inject } from '@adonisjs/core'
import app from '@adonisjs/core/services/app'
import { FireflyApiError, FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { SettingsService } from '#services/settings_service'
import cache from '@adonisjs/cache/services/main'
import { currentMonth, monthPeriod, previousMonth, type Period } from '#lib/period'
import { monthlyReportMessage } from '#embeds/monthly_report'
import { chartAttachment } from '#charts/renderer'
import { expensesDonutConfig, trendChartConfig, type TrendPoint } from '#charts/report'
import type { InsightEntry, Transaction } from '#types/firefly'
import type { OutgoingMessage } from '#types/messages'
import { translator, type Translator } from '#lib/i18n'
import AiReport, { withAdvice } from '#features/ai_report'

/**
 * Calcul repris à l'identique de `firefly-notify.py report` (docs/legacy).
 */

export interface InsightRow {
  name: string
  amount: number
}

export interface ReportInput {
  month: string
  income: InsightRow[]
  expenses: InsightRow[]
  previousExpenses: InsightRow[]
  budgets: InsightRow[]
  noBudget: InsightRow[]
  previousBudgets: InsightRow[]
  expenseAccounts: InsightRow[]
  savings: number
  /** Dépenses par catégorie (ajout au script d'origine, facultatif). */
  categories?: InsightRow[]
  noCategory?: InsightRow[]
  previousCategories?: InsightRow[]
}

export interface BudgetLine {
  name: string
  amount: number
  delta: string
}

export interface Report {
  month: string
  income: number
  expenses: number
  expensesDelta: string
  savings: number
  /** Taux d'épargne arrondi (« 23 % »), ou null si aucun revenu. */
  savingsRate: number | null
  balance: number
  budgets: BudgetLine[]
  /** Même forme que `budgets`, par catégorie ; vide si aucune donnée. */
  categories: BudgetLine[]
  topExpenses: InsightRow[]
}

/** Profondeur du graphique de tendance du rapport, en mois. */
const TREND_MONTHS = 6
const TOP_COUNT = 5

/**
 * `round()` de Python 3 : arrondi au pair le plus proche sur les demi-entiers.
 */
export function pyRound(value: number): number {
  const floor = Math.floor(value)
  const diff = value - floor
  if (diff === 0.5) return floor % 2 === 0 ? floor : floor + 1
  return Math.round(value)
}

/**
 * Lignes `/insight/*` → montants positifs, comme `insight()` du script.
 */
export function toInsightRows(entries: InsightEntry[], tr: Translator): InsightRow[] {
  return entries.map((entry) => ({
    name: entry.name || tr.t('report.unnamed'),
    amount: Math.abs(Number(entry.difference_float) || 0),
  }))
}

export function sumRows(rows: InsightRow[]): number {
  return rows.reduce((sum, row) => sum + row.amount, 0)
}

/**
 * Évolution affichée : vide sans valeur précédente, « (=) » si 0 %.
 */
export function delta(current: number, previous: number | undefined, tr: Translator): string {
  if (!previous) return ''
  const change = pyRound(((current - previous) / previous) * 100)
  if (change === 0) return ' (=)'
  return ` (${tr.signedPercent(change)})`
}

/**
 * Épargne nette : transferts entrants moins sortants des comptes d'épargne,
 * hors transferts entre deux comptes d'épargne (neutres).
 */
export function computeSavings(
  savingsNames: string[],
  accounts: { id: string; name: string }[],
  transfersByAccount: Map<string, Transaction[]>
): number {
  const byName = new Map(accounts.map((a) => [a.name, a.id]))
  let net = 0
  for (const name of savingsNames) {
    const accountId = byName.get(name)
    if (!accountId) continue
    for (const t of transfersByAccount.get(accountId) ?? []) {
      const amount = Math.abs(Number.parseFloat(t.amount))
      if (
        savingsNames.includes(t.destination_name ?? '') &&
        savingsNames.includes(t.source_name ?? '')
      ) {
        continue
      }
      net += String(t.destination_id) === String(accountId) ? amount : -amount
    }
  }
  return net
}

/**
 * Rapport à partir des données brutes (fonction pure, testable).
 */
export function computeReport(input: ReportInput, tr: Translator): Report {
  const income = sumRows(input.income)
  const expenses = sumRows(input.expenses)
  const previousExpenses = sumRows(input.previousExpenses)

  // dict Python : une entrée par nom, la dernière l'emporte.
  const budgets = new Map(input.budgets.map((r) => [r.name, r.amount]))
  const noBudget = sumRows(input.noBudget)
  if (noBudget) budgets.set(tr.t('report.noBudget'), noBudget)
  const previousBudgets = new Map(input.previousBudgets.map((r) => [r.name, r.amount]))

  return {
    month: input.month,
    income,
    expenses,
    expensesDelta: delta(expenses, previousExpenses, tr),
    savings: input.savings,
    savingsRate: income ? pyRound((input.savings / income) * 100) : null,
    balance: income - expenses,
    budgets: [...budgets.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, amount]) => ({
        name,
        amount,
        delta: delta(amount, previousBudgets.get(name), tr),
      })),
    categories: breakdown(
      input.categories ?? [],
      input.noCategory ?? [],
      input.previousCategories ?? [],
      tr
    ),
    topExpenses: [...input.expenseAccounts].sort((a, b) => b.amount - a.amount).slice(0, TOP_COUNT),
  }
}

/**
 * Répartition triée avec évolution, même règle que les budgets du script.
 */
function breakdown(
  rows: InsightRow[],
  missing: InsightRow[],
  previous: InsightRow[],
  tr: Translator
): BudgetLine[] {
  const current = new Map(rows.map((r) => [r.name, r.amount]))
  const missingTotal = sumRows(missing)
  if (missingTotal) current.set(tr.t('report.noCategory'), missingTotal)
  const before = new Map(previous.map((r) => [r.name, r.amount]))
  return [...current.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, amount]) => ({ name, amount, delta: delta(amount, before.get(name), tr) }))
}

/**
 * F5 — rapport mensuel (salon #rapports).
 */
@inject()
export default class MonthlyReport {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog,
    private readonly settings: SettingsService
  ) {}

  /** `month` au format AAAA-MM. */
  async build(month: string): Promise<OutgoingMessage> {
    const tr = await translator()
    const report = await this.compute(month, tr)
    const [donut, categoryDonut, points] = await Promise.all([
      chartAttachment(`depenses-${month}.png`, expensesDonutConfig(report.budgets, tr)),
      chartAttachment(`categories-${month}.png`, expensesDonutConfig(report.categories, tr)),
      this.trend(month, tr),
    ])
    const trend = await chartAttachment(`tendance-${month}.png`, trendChartConfig(points, tr))
    // Conseils IA (U1) : résolus à l'exécution, ai_report important goals qui importe ce fichier.
    const advice = await (await app.container.make(AiReport)).advise(report, points, tr)
    return {
      channel: 'reports',
      ...withAdvice(
        monthlyReportMessage(report, tr, { donut, trend, categories: categoryDonut }),
        advice,
        tr
      ),
    }
  }

  /**
   * Revenus, dépenses et épargne des `TREND_MONTHS` mois jusqu'à `month`,
   * avec le même calcul que le rapport. Les mois clos sont mis en cache 6 h
   * (un rapport relance sinon ~10 appels Firefly par mois affiché).
   */
  private async trend(month: string, tr: Translator): Promise<TrendPoint[]> {
    const months: string[] = [month]
    while (months.length < TREND_MONTHS) months.unshift(previousMonth(months[0]))
    const current = currentMonth()
    const points: TrendPoint[] = []
    for (const m of months) {
      try {
        const report =
          m < current
            ? await cache.getOrSet({
                key: `report:${m}`,
                ttl: '6h',
                factory: () => this.compute(m, tr),
              })
            : await this.compute(m, tr)
        points.push({
          month: m,
          income: report.income,
          expenses: report.expenses,
          savings: report.savings,
        })
      } catch {
        // Mois illisible (Firefly lent, données absentes) : on l'omet du graphique.
      }
    }
    return points
  }

  async compute(month: string, tr: Translator): Promise<Report> {
    const period = monthPeriod(month)
    const previous = monthPeriod(previousMonth(month))

    const [
      income,
      expenses,
      previousExpenses,
      budgets,
      noBudget,
      previousBudgets,
      expenseAccounts,
      savings,
      categories,
      noCategory,
      previousCategories,
    ] = await Promise.all([
      this.insight('income/total', period, tr),
      this.insight('expense/total', period, tr),
      this.insight('expense/total', previous, tr),
      this.insight('expense/budget', period, tr),
      this.insight('expense/no-budget', period, tr),
      this.insight('expense/budget', previous, tr),
      this.insight('expense/expense', period, tr),
      this.savings(period),
      this.insight('expense/category', period, tr),
      this.insight('expense/no-category', period, tr),
      this.insight('expense/category', previous, tr),
    ])

    return computeReport(
      {
        month,
        income,
        expenses,
        previousExpenses,
        budgets,
        noBudget,
        previousBudgets,
        expenseAccounts,
        savings,
        categories,
        noCategory,
        previousCategories,
      },
      tr
    )
  }

  /**
   * Erreur HTTP de Firefly → liste vide, comme le script d'origine.
   */
  private async insight(kind: string, period: Period, tr: Translator): Promise<InsightRow[]> {
    try {
      return toInsightRows(await this.firefly.insight(kind, period), tr)
    } catch (error) {
      if (error instanceof FireflyApiError) return []
      throw error
    }
  }

  private async savings(period: Period): Promise<number> {
    const accounts = await this.catalog.assetAccounts()
    const names = await this.settings.get('savingsAccounts')
    const transfers = new Map<string, Transaction[]>()
    for (const account of accounts.filter((a) => names.includes(a.name))) {
      transfers.set(
        account.id,
        await this.firefly.listAccountTransactions(account.id, { type: 'transfer', ...period })
      )
    }
    return computeSavings(names, accounts, transfers)
  }
}
