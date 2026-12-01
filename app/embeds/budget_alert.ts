import { formatDate, formatEuro, formatMonth, formatPercent, progressBar } from '#lib/format'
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
  chart: FileAttachment | null = null
): OutgoingMessage {
  const icon = level === 100 ? '🔴' : '🟠'
  const remaining = status.limit - status.spent
  const top = topExpenses
    .map((e) => `${formatDate(e.date)} · **${formatEuro(e.amount)}** · ${e.description}`)
    .join('\n')

  return {
    channel: 'finances',
    files: chart ? [chart] : undefined,
    embeds: [
      {
        title: `${icon} Budget ${status.name} : ${formatPercent(status.ratio)}`,
        description: `\`${progressBar(status.ratio)}\` — ${formatMonth(month)}`,
        color: level === 100 ? Colors.danger : Colors.warning,
        fields: [
          { name: 'Dépensé', value: formatEuro(status.spent), inline: true },
          { name: 'Limite', value: formatEuro(status.limit), inline: true },
          {
            name: remaining >= 0 ? 'Reste' : 'Dépassement',
            value: formatEuro(Math.abs(remaining)),
            inline: true,
          },
          ...(top ? [{ name: 'Plus grosses dépenses du mois', value: top }] : []),
        ],
        // Dépense cumulée du mois face au rythme régulier jusqu'à la limite
        image: chart?.name,
        timestamp: new Date().toISOString(),
      },
    ],
  }
}
