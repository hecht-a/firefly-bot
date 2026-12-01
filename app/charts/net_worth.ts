import type { ChartConfiguration } from 'chart.js'
import { ChartTheme } from '#charts/theme'
import type { Translator } from '#lib/i18n'
import type { ChartDataSet } from '#types/firefly'

export interface NetWorthPoint {
  /** AAAA-MM-JJ */
  date: string
  value: number
}

/**
 * Patrimoine net par date à partir de `/chart/account/overview` :
 * somme des comptes d'actif, moins la valeur absolue des passifs.
 * Les comptes exclus du patrimoine net (`include_net_worth: false`) sont ignorés.
 */
export function netWorthSeries(
  sets: ChartDataSet[],
  liabilities: Set<string>,
  excluded: Set<string>
): NetWorthPoint[] {
  const totals = new Map<string, number>()
  for (const set of sets) {
    if (excluded.has(set.label)) continue
    const isLiability = liabilities.has(set.label)
    for (const [key, raw] of Object.entries(set.entries ?? {})) {
      const value = typeof raw === 'number' ? raw : Number.parseFloat(String(raw))
      if (!Number.isFinite(value)) continue
      const date = key.slice(0, 10)
      totals.set(date, (totals.get(date) ?? 0) + (isLiability ? -Math.abs(value) : value))
    }
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, value]) => ({ date, value: Math.round(value * 100) / 100 }))
}

/**
 * `/balance` : évolution du patrimoine net.
 */
export function netWorthChartConfig(
  points: NetWorthPoint[],
  tr: Translator
): ChartConfiguration<'line'> | null {
  if (points.length < 2) return null
  return {
    type: 'line',
    data: {
      labels: points.map((p) => tr.shortMonth(p.date)),
      datasets: [
        {
          label: tr.t('charts.netWorth'),
          data: points.map((p) => p.value),
          borderColor: ChartTheme.line,
          backgroundColor: `${ChartTheme.line}33`,
          fill: true,
          borderWidth: 3,
          pointRadius: 4,
          tension: 0.25,
        },
      ],
    },
    options: {
      // Marge à droite : le libellé du dernier mois ne déborde pas.
      layout: { padding: { top: 20, bottom: 20, left: 20, right: 44 } },
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { display: false } },
        y: { ticks: { callback: (v) => tr.moneyTick(v) }, grid: { color: ChartTheme.grid } },
      },
    },
  }
}
