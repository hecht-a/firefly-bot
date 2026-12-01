import type { ChartConfiguration } from 'chart.js'
import { ChartTheme, euroTick, ratioColor } from '#charts/theme'
import { monthPeriod } from '#lib/period'

export interface DatedAmount {
  date: string
  amount: number
}

/**
 * Dépense cumulée jour par jour du 1er jusqu'à `todayDate` inclus
 * (ou jusqu'à la fin du mois si celui-ci est passé).
 */
export function cumulativeByDay(
  expenses: DatedAmount[],
  month: string,
  todayDate: string
): number[] {
  const lastDay = Number(monthPeriod(month).end.slice(8, 10))
  const upTo = todayDate.startsWith(month) ? Number(todayDate.slice(8, 10)) : lastDay
  const perDay = Array.from({ length: upTo }, () => 0)
  for (const expense of expenses) {
    if (!expense.date.startsWith(month)) continue
    const day = Number(expense.date.slice(8, 10))
    if (day >= 1 && day <= upTo) perDay[day - 1] += Math.abs(expense.amount)
  }
  let total = 0
  return perDay.map((amount) => Math.round((total += amount) * 100) / 100)
}

/**
 * Alerte budget : dépense cumulée comparée au rythme régulier qui mène
 * pile à la limite en fin de mois.
 */
export function budgetPaceChartConfig(input: {
  month: string
  limit: number
  cumulative: number[]
}): ChartConfiguration<'line'> {
  const days = Number(monthPeriod(input.month).end.slice(8, 10))
  const labels = Array.from({ length: days }, (_, i) => String(i + 1))
  const spent = input.cumulative.at(-1) ?? 0
  const color = ratioColor(input.limit > 0 ? spent / input.limit : 0)

  return {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          label: 'Dépensé',
          data: input.cumulative,
          borderColor: color,
          backgroundColor: `${color}33`,
          fill: true,
          borderWidth: 3,
          pointRadius: 0,
          stepped: true,
        },
        {
          label: 'Rythme régulier',
          data: labels.map((_, i) => Math.round(((input.limit * (i + 1)) / days) * 100) / 100),
          borderColor: ChartTheme.muted,
          borderDash: [6, 6],
          borderWidth: 2,
          pointRadius: 0,
        },
        {
          label: 'Limite',
          data: labels.map(() => input.limit),
          borderColor: ChartTheme.danger,
          borderDash: [2, 4],
          borderWidth: 2,
          pointRadius: 0,
        },
      ],
    },
    options: {
      plugins: { legend: { position: 'bottom', labels: { boxWidth: 18 } } },
      scales: {
        x: { grid: { display: false }, ticks: { maxTicksLimit: 16 } },
        y: { min: 0, ticks: { callback: (v) => euroTick(v) }, grid: { color: ChartTheme.grid } },
      },
    },
  }
}
