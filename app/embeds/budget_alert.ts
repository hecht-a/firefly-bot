import { progressBar } from '#lib/format'
import type { Translator } from '#lib/i18n'
import { Colors, type FileAttachment, type OutgoingMessage } from '#types/messages'
import type { BudgetStatus } from '#services/budget_status'

export interface TopExpense {
  date: string
  description: string
  amount: number
}

/**
 * Alerte de seuil de budget (F2) : orange à 80 %, rouge à 100 %.
 */
export function budgetAlertMessage(
  status: BudgetStatus,
  level: 80 | 100,
  month: string,
  topExpenses: TopExpense[],
  tr: Translator,
  chart: FileAttachment | null = null
): OutgoingMessage {
  const icon = level === 100 ? '🔴' : '🟠'
  const remaining = status.limit - status.spent
  const top = topExpenses
    .map((e) => `${tr.date(e.date)} · **${tr.money(e.amount)}** · ${e.description}`)
    .join('\n')

  return {
    channel: 'finances',
    files: chart ? [chart] : undefined,
    embeds: [
      {
        title: tr.t('budgets.alert.title', {
          icon,
          name: status.name,
          percent: tr.percent(status.ratio),
        }),
        description: `\`${progressBar(status.ratio)}\` — ${tr.month(month)}`,
        color: level === 100 ? Colors.danger : Colors.warning,
        fields: [
          { name: tr.t('budgets.alert.spent'), value: tr.money(status.spent), inline: true },
          { name: tr.t('budgets.alert.limit'), value: tr.money(status.limit), inline: true },
          {
            name: tr.t(remaining >= 0 ? 'budgets.alert.remaining' : 'budgets.alert.overspent'),
            value: tr.money(Math.abs(remaining)),
            inline: true,
          },
          ...(top ? [{ name: tr.t('budgets.alert.topExpenses'), value: top }] : []),
        ],
        // Dépense cumulée du mois face au rythme régulier jusqu'à la limite
        image: chart?.name,
        timestamp: new Date().toISOString(),
      },
    ],
  }
}
