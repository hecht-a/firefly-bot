import { inject } from '@adonisjs/core'
import { FireflyClient } from '#services/firefly_client'
import { BudgetStatusService } from '#services/budget_status'
import { formatEuro, formatMonth, formatPercent, progressBar } from '#lib/format'
import { currentMonth, monthPeriod, today } from '#lib/period'
import { chartAttachment } from '#charts/renderer'
import { budgetsChartConfig, budgetsChartHeight } from '#charts/budgets'
import { netWorthChartConfig, netWorthSeries } from '#charts/net_worth'
import { Colors, type FileAttachment, type Message } from '#types/messages'

const BUDGETS_CHART = 'budgets.png'
const NET_WORTH_CHART = 'patrimoine.png'
/** Profondeur de la courbe de patrimoine, en mois. */
const NET_WORTH_MONTHS = 12

/**
 * `/solde` et `/budgets` : vues instantanées des comptes et budgets.
 */
@inject()
export default class Overview {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly budgetStatus: BudgetStatusService
  ) {}

  async balances(): Promise<Message> {
    const [assets, liabilities] = await Promise.all([
      this.firefly.listAccounts('asset'),
      this.firefly.listAccounts('liabilities'),
    ])
    const activeAssets = assets.filter((a) => a.attributes.active)
    const activeLiabilities = liabilities.filter((a) => a.attributes.active)

    const balance = (value: string) => Number.parseFloat(value) || 0
    const inNetWorth = (a: { attributes: { include_net_worth?: boolean } }) =>
      a.attributes.include_net_worth !== false

    const assetLines = activeAssets.map(
      (a) => `${a.attributes.name} : **${formatEuro(balance(a.attributes.current_balance))}**`
    )
    const liabilityLines = activeLiabilities.map(
      (a) =>
        `${a.attributes.name} : **${formatEuro(-Math.abs(balance(a.attributes.current_balance)))}**`
    )

    const totalAssets = activeAssets
      .filter(inNetWorth)
      .reduce((sum, a) => sum + balance(a.attributes.current_balance), 0)
    const totalLiabilities = activeLiabilities
      .filter(inNetWorth)
      .reduce((sum, a) => sum + Math.abs(balance(a.attributes.current_balance)), 0)

    const chart = await this.netWorthChart(
      new Set(liabilities.map((a) => a.attributes.name)),
      new Set(
        [...assets, ...liabilities].filter((a) => !inNetWorth(a)).map((a) => a.attributes.name)
      )
    )

    return {
      files: chart ? [chart] : undefined,
      embeds: [
        {
          title: '🏦 Soldes',
          image: chart?.name,
          color: Colors.info,
          fields: [
            { name: 'Comptes', value: assetLines.join('\n') || 'Aucun compte' },
            ...(liabilityLines.length
              ? [{ name: 'Passifs', value: liabilityLines.join('\n') }]
              : []),
            { name: 'Patrimoine net', value: `**${formatEuro(totalAssets - totalLiabilities)}**` },
          ],
          footer: chart ? `Patrimoine net sur ${NET_WORTH_MONTHS} mois` : undefined,
          timestamp: new Date().toISOString(),
        },
      ],
    }
  }

  /**
   * Courbe du patrimoine net, fin de chaque mois. `null` si Firefly ne fournit
   * pas l'historique : `/solde` répond quand même avec les soldes.
   */
  private async netWorthChart(
    liabilities: Set<string>,
    excluded: Set<string>
  ): Promise<FileAttachment | null> {
    try {
      // 1er jour du mois, il y a NET_WORTH_MONTHS - 1 mois (mois en cours inclus).
      const [year, month] = currentMonth().split('-').map(Number)
      const start = new Date(Date.UTC(year, month - NET_WORTH_MONTHS, 1)).toISOString().slice(0, 10)
      const sets = await this.firefly.accountBalanceHistory({ start, end: today(), period: '1M' })
      const series = netWorthSeries(sets, liabilities, excluded)
      return chartAttachment(NET_WORTH_CHART, netWorthChartConfig(series))
    } catch {
      return null
    }
  }

  async budgets(month: string = currentMonth()): Promise<Message> {
    const period = monthPeriod(month)
    // Mois en cours : jusqu'à aujourd'hui, comme le script d'origine.
    if (month === currentMonth()) period.end = today()
    const computed = await this.budgetStatus.compute(period)
    const statuses = computed.sort((a, b) => b.ratio - a.ratio)

    const chart = await chartAttachment(BUDGETS_CHART, budgetsChartConfig(statuses), {
      height: budgetsChartHeight(statuses),
    })

    // Avec le graphique, le texte reste compact (pas de barres en caractères).
    const lines = statuses.map((s) => {
      if (s.limit <= 0) return `**${s.name}** · ${formatEuro(s.spent)} (sans limite)`
      const icon = s.ratio >= 1 ? '🔴' : s.ratio >= 0.8 ? '🟠' : '🟢'
      const bar = chart ? '' : `\n\`${progressBar(s.ratio)}\``
      return `${icon} **${s.name}** · ${formatEuro(s.spent)} / ${formatEuro(s.limit)} (${formatPercent(s.ratio)})${bar}`
    })

    return {
      files: chart ? [chart] : undefined,
      embeds: [
        {
          title: `📊 Budgets — ${formatMonth(month)}`,
          description: lines.join('\n') || 'Aucun budget actif.',
          color: Colors.info,
          image: chart?.name,
          timestamp: new Date().toISOString(),
        },
      ],
    }
  }
}
