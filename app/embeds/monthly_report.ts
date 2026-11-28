import { formatEuro, formatMonth } from '#lib/format'
import { Colors, type Message } from '#types/messages'
import type { Report } from '#features/monthly_report'

/**
 * F5 — rapport mensuel, mêmes lignes que `firefly-notify.py report`.
 */
export function monthlyReportMessage(report: Report): Message {
  const savingsRate = report.savingsRate === null ? '' : ` (${report.savingsRate} % des revenus)`
  const budgets = report.budgets
    .map((b) => `- ${b.name} : ${formatEuro(b.amount)}${b.delta}`)
    .join('\n')
  const top = report.topExpenses.map((r) => `- ${r.name} : ${formatEuro(r.amount)}`).join('\n')

  return {
    embeds: [
      {
        title: `📊 Bilan ${formatMonth(report.month)}`,
        color: Colors.report,
        fields: [
          { name: 'Revenus', value: formatEuro(report.income), inline: true },
          {
            name: 'Dépenses',
            value: `${formatEuro(report.expenses)}${report.expensesDelta}`,
            inline: true,
          },
          {
            name: 'Épargne nette',
            value: `${formatEuro(report.savings)}${savingsRate}`,
            inline: true,
          },
          { name: 'Solde du mois', value: `**${formatEuro(report.balance)}**` },
          { name: 'Par budget', value: budgets || 'Aucune dépense budgétée.' },
          ...(top ? [{ name: 'Top dépenses', value: top }] : []),
        ],
        timestamp: new Date().toISOString(),
      },
    ],
  }
}
