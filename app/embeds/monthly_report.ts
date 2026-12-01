import type { Translator } from '#lib/i18n'
import { Colors, type FileAttachment, type Message } from '#types/messages'
import type { Report } from '#features/monthly_report'

/**
 * F5 — rapport mensuel, mêmes lignes que `firefly-notify.py report`.
 */
export function monthlyReportMessage(
  report: Report,
  tr: Translator,
  charts: {
    donut?: FileAttachment | null
    trend?: FileAttachment | null
    categories?: FileAttachment | null
  } = {}
): Message {
  const savingsRate =
    report.savingsRate === null
      ? ''
      : ` ${tr.t('report.savingsRate', { rate: String(report.savingsRate) })}`
  const line = (name: string, amount: number, suffix = '') =>
    tr.t('report.line', { name, amount: tr.money(amount), suffix })
  const budgets = report.budgets.map((b) => line(b.name, b.amount, b.delta)).join('\n')
  const top = report.topExpenses.map((r) => line(r.name, r.amount)).join('\n')

  const files = [charts.donut, charts.trend, charts.categories].filter((f): f is FileAttachment =>
    Boolean(f)
  )
  return {
    files: files.length ? files : undefined,
    embeds: [
      {
        title: tr.t('report.title', { month: tr.month(report.month) }),
        color: Colors.report,
        fields: [
          { name: tr.t('report.income'), value: tr.money(report.income), inline: true },
          {
            name: tr.t('report.expenses'),
            value: `${tr.money(report.expenses)}${report.expensesDelta}`,
            inline: true,
          },
          {
            name: tr.t('report.netSavings'),
            value: `${tr.money(report.savings)}${savingsRate}`,
            inline: true,
          },
          { name: tr.t('report.balance'), value: `**${tr.money(report.balance)}**` },
          { name: tr.t('report.byBudget'), value: budgets || tr.t('report.noBudgetedExpense') },
          ...(top ? [{ name: tr.t('report.topExpenses'), value: top }] : []),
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
              title: tr.t('report.byCategory'),
              description: categoryLines(report, tr),
              color: Colors.report,
              image: charts.categories?.name,
            },
          ]
        : []),
      ...(charts.trend
        ? [
            {
              title: tr.t('report.trendTitle'),
              description: tr.t('report.trendDescription'),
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

function categoryLines(report: Report, tr: Translator): string {
  const shown = report.categories.slice(0, CATEGORY_LINES)
  const rest = report.categories.slice(CATEGORY_LINES)
  const lines = shown.map((c) =>
    tr.t('report.line', { name: c.name, amount: tr.money(c.amount), suffix: c.delta })
  )
  if (rest.length) {
    const total = rest.reduce((sum, c) => sum + c.amount, 0)
    lines.push(tr.t('report.otherCategories', { count: rest.length, amount: tr.money(total) }))
  }
  return lines.join('\n')
}
