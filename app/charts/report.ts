import type { ChartConfiguration, Plugin } from 'chart.js'
import { ChartTheme, euroTick, shortMonth } from '#charts/theme'
import type { BudgetLine } from '#features/monthly_report'

/** Au-delà, les plus petits budgets sont regroupés dans « Autres ». */
const DONUT_SLICES = 7

export interface TrendPoint {
  /** AAAA-MM */
  month: string
  income: number
  expenses: number
  savings: number
}

/**
 * Total au centre du donut.
 */
function centerTotal(total: number): Plugin<'doughnut'> {
  return {
    id: 'centerTotal',
    afterDatasetsDraw(chart) {
      const meta = chart.getDatasetMeta(0)
      const arc = meta.data[0] as unknown as { x: number; y: number } | undefined
      if (!arc) return
      const { ctx } = chart
      ctx.save()
      ctx.textAlign = 'center'
      ctx.fillStyle = ChartTheme.muted
      ctx.font = `500 15px ${ChartTheme.font}`
      ctx.fillText('Dépenses', arc.x, arc.y - 16)
      ctx.fillStyle = ChartTheme.text
      ctx.font = `700 26px ${ChartTheme.font}`
      ctx.fillText(euroTick(total), arc.x, arc.y + 16)
      ctx.restore()
    },
  }
}

/**
 * Répartition des dépenses du mois par budget (donut).
 */
export function expensesDonutConfig(budgets: BudgetLine[]): ChartConfiguration<'doughnut'> | null {
  const positive = budgets.filter((b) => b.amount > 0).sort((a, b) => b.amount - a.amount)
  if (positive.length === 0) return null

  const head = positive.slice(0, DONUT_SLICES)
  const rest = positive.slice(DONUT_SLICES).reduce((sum, b) => sum + b.amount, 0)
  const slices = rest > 0 ? [...head, { name: 'Autres', amount: rest }] : head
  const total = slices.reduce((sum, s) => sum + s.amount, 0)

  return {
    type: 'doughnut',
    data: {
      labels: slices.map((s) => `${s.name} · ${euroTick(s.amount)}`),
      datasets: [
        {
          data: slices.map((s) => Math.round(s.amount * 100) / 100),
          backgroundColor: slices.map((_, i) => ChartTheme.palette[i % ChartTheme.palette.length]),
          borderColor: ChartTheme.background,
          borderWidth: 3,
        },
      ],
    },
    options: {
      cutout: '62%',
      plugins: {
        legend: { position: 'right', labels: { boxWidth: 16, padding: 14 } },
      },
    },
    plugins: [centerTotal(total)],
  }
}

/**
 * Revenus et dépenses (barres) et épargne nette (ligne) sur plusieurs mois.
 */
export function trendChartConfig(points: TrendPoint[]): ChartConfiguration | null {
  if (points.length === 0) return null
  return {
    type: 'bar',
    data: {
      labels: points.map((p) => shortMonth(p.month)),
      datasets: [
        {
          type: 'bar',
          label: 'Revenus',
          data: points.map((p) => p.income),
          backgroundColor: ChartTheme.income,
          borderRadius: 4,
          order: 2,
        },
        {
          type: 'bar',
          label: 'Dépenses',
          data: points.map((p) => p.expenses),
          backgroundColor: ChartTheme.expense,
          borderRadius: 4,
          order: 2,
        },
        {
          type: 'line',
          label: 'Épargne nette',
          data: points.map((p) => p.savings),
          borderColor: ChartTheme.savings,
          backgroundColor: ChartTheme.savings,
          borderWidth: 3,
          pointRadius: 5,
          tension: 0.25,
          order: 1,
        },
      ],
    },
    options: {
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 18 } } },
      scales: {
        x: { grid: { display: false } },
        y: { ticks: { callback: (v) => euroTick(v) }, grid: { color: ChartTheme.grid } },
      },
    },
  }
}
