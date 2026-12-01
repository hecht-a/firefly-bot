import { formatEuro, formatMonth } from '#lib/format'
import { Colors, type FileAttachment, type Message } from '#types/messages'
import type { Report } from '#features/monthly_report'

/**
 * F5 — rapport mensuel, mêmes lignes que `firefly-notify.py report`.
 */
export function monthlyReportMessage(
  report: Report,
  charts: {
    donut?: FileAttachment | null
    trend?: FileAttachment | null
    categories?: FileAttachment | null
  } = {}
): Message {
  const savingsRate = report.savingsRate === null ? '' : ` (${report.savingsRate} % des revenus)`
  const budgets = report.budgets
    .map((b) => `- ${b.name} : ${formatEuro(b.amount)}${b.delta}`)
    .join('\n')
  const top = report.topExpenses.map((r) => `- ${r.name} : ${formatEuro(r.amount)}`).join('\n')

  const files = [charts.donut, charts.trend, charts.categories].filter((f): f is FileAttachment =>
    Boolean(f)
  )
  return {
    files: files.length ? files : undefined,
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
        // Répartition des dépenses du mois par budget
        image: charts.donut?.name,
        timestamp: new Date().toISOString(),
      },
      // Chaque image jointe est affichée dans un embed (jamais en pièce jointe libre).
      // Par catégorie : section ajoutée au rapport d'origine (texte + donut).
      ...(report.categories.length
        ? [
            {
              title: 'Par catégorie',
              description: categoryLines(report),
              color: Colors.report,
              image: charts.categories?.name,
            },
          ]
        : []),
      ...(charts.trend
        ? [
            {
              title: 'Tendance sur 6 mois',
              description: 'Revenus et dépenses (barres), épargne nette (ligne).',
              color: Colors.report,
              image: charts.trend.name,
            },
          ]
        : []),
    ],
  }
}

/** Au-delà, les plus petites catégories sont regroupées en une ligne. */
const CATEGORY_LINES = 15

function categoryLines(report: Report): string {
  const shown = report.categories.slice(0, CATEGORY_LINES)
  const rest = report.categories.slice(CATEGORY_LINES)
  const lines = shown.map((c) => `- ${c.name} : ${formatEuro(c.amount)}${c.delta}`)
  if (rest.length) {
    const total = rest.reduce((sum, c) => sum + c.amount, 0)
    lines.push(`- ${rest.length} autres : ${formatEuro(total)}`)
  }
  return lines.join('\n')
}
