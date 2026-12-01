import type { ChartConfiguration, Plugin } from 'chart.js'
import { ChartTheme, ratioColor } from '#charts/theme'
import type { Translator } from '#lib/i18n'
import type { BudgetStatus } from '#services/budget_status'

/** Au-delà, la barre est coupée (le montant exact reste écrit). */
const MAX_DISPLAY_PERCENT = 150
const TICK_STEP = 20

/**
 * Lignes verticales des seuils 80 % et 100 %.
 */
const thresholds: Plugin<'bar'> = {
  id: 'thresholds',
  afterDatasetsDraw(chart) {
    const { ctx, chartArea, scales } = chart
    ctx.save()
    for (const [value, color] of [
      [80, ChartTheme.warning],
      [100, ChartTheme.danger],
    ] as const) {
      const x = scales.x.getPixelForValue(value)
      ctx.strokeStyle = color
      ctx.lineWidth = 2
      ctx.setLineDash([6, 6])
      ctx.beginPath()
      ctx.moveTo(x, chartArea.top)
      ctx.lineTo(x, chartArea.bottom)
      ctx.stroke()
    }
    ctx.restore()
  },
}

/**
 * Montants « dépensé / limite » écrits au bout de chaque barre.
 */
function amountLabels(statuses: BudgetStatus[], tr: Translator): Plugin<'bar'> {
  return {
    id: 'amountLabels',
    afterDatasetsDraw(chart) {
      const { ctx } = chart
      const meta = chart.getDatasetMeta(0)
      ctx.save()
      ctx.font = `600 14px ${ChartTheme.font}`
      ctx.fillStyle = ChartTheme.text
      ctx.textBaseline = 'middle'
      meta.data.forEach((bar, index) => {
        const status = statuses[index]
        const label = `${tr.moneyTick(status.spent)} / ${tr.moneyTick(status.limit)}`
        const { x, y } = bar.getProps(['x', 'y'], true) as { x: number; y: number }
        const width = ctx.measureText(label).width
        // Dans la barre si elle est assez longue, sinon juste après.
        const inside = x - chart.chartArea.left > width + 24
        ctx.textAlign = inside ? 'right' : 'left'
        ctx.fillStyle = inside ? ChartTheme.onBar : ChartTheme.text
        ctx.fillText(label, inside ? x - 10 : x + 10, y)
      })
      ctx.restore()
    },
  }
}

/**
 * `/budgets` : une barre par budget limité, en % de la limite.
 * `null` si aucun budget n'a de limite ce mois-ci.
 */
export function budgetsChartConfig(
  statuses: BudgetStatus[],
  tr: Translator
): ChartConfiguration<'bar'> | null {
  const limited = statuses.filter((s) => s.limit > 0).sort((a, b) => b.ratio - a.ratio)
  if (limited.length === 0) return null

  const percents = limited.map((s) => Math.round(s.ratio * 1000) / 10)
  // Multiple du pas de graduation (20 %), sinon les deux dernières se chevauchent.
  const maxPercent = Math.min(
    MAX_DISPLAY_PERCENT + 10,
    Math.max(120, Math.ceil(Math.max(...percents) / TICK_STEP) * TICK_STEP)
  )

  return {
    type: 'bar',
    data: {
      labels: limited.map((s) => s.name),
      datasets: [
        {
          data: percents.map((p) => Math.min(p, maxPercent)),
          backgroundColor: limited.map((s) => ratioColor(s.ratio)),
          borderRadius: 6,
          barPercentage: 0.75,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      plugins: { legend: { display: false } },
      scales: {
        x: {
          min: 0,
          max: maxPercent,
          ticks: { callback: (value) => tr.t('common.percent', { value }), stepSize: TICK_STEP },
          grid: { color: ChartTheme.grid },
        },
        y: { grid: { display: false }, ticks: { font: { size: 16, weight: 600 } } },
      },
    },
    plugins: [thresholds, amountLabels(limited, tr)],
  }
}

/**
 * Hauteur adaptée au nombre de budgets.
 */
export function budgetsChartHeight(statuses: BudgetStatus[]): number {
  const count = statuses.filter((s) => s.limit > 0).length
  return Math.max(260, 90 + count * 56)
}
