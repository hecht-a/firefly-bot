import { inject } from '@adonisjs/core'
import { FireflyClient } from '#services/firefly_client'
import { BudgetStatusService } from '#services/budget_status'
import { formatEuro, formatMonth, formatPercent, progressBar } from '#lib/format'
import { currentMonth, monthPeriod, today } from '#lib/period'
import { Colors, type Message } from '#types/messages'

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

    return {
      embeds: [
        {
          title: '🏦 Soldes',
          color: Colors.info,
          fields: [
            { name: 'Comptes', value: assetLines.join('\n') || 'Aucun compte' },
            ...(liabilityLines.length
              ? [{ name: 'Passifs', value: liabilityLines.join('\n') }]
              : []),
            { name: 'Patrimoine net', value: `**${formatEuro(totalAssets - totalLiabilities)}**` },
          ],
          timestamp: new Date().toISOString(),
        },
      ],
    }
  }

  async budgets(month: string = currentMonth()): Promise<Message> {
    const period = monthPeriod(month)
    // Mois en cours : jusqu'à aujourd'hui, comme le script d'origine.
    if (month === currentMonth()) period.end = today()
    const computed = await this.budgetStatus.compute(period)
    const statuses = computed.sort((a, b) => b.ratio - a.ratio)

    const lines = statuses.map((s) => {
      if (s.limit <= 0) return `**${s.name}** · ${formatEuro(s.spent)} (sans limite)`
      const icon = s.ratio >= 1 ? '🔴' : s.ratio >= 0.8 ? '🟠' : '🟢'
      return `${icon} **${s.name}** · ${formatEuro(s.spent)} / ${formatEuro(s.limit)}\n\`${progressBar(s.ratio)}\` ${formatPercent(s.ratio)}`
    })

    return {
      embeds: [
        {
          title: `📊 Budgets — ${formatMonth(month)}`,
          description: lines.join('\n') || 'Aucun budget actif.',
          color: Colors.info,
          timestamp: new Date().toISOString(),
        },
      ],
    }
  }
}
