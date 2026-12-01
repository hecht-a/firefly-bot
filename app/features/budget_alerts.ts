import { inject } from '@adonisjs/core'
import { FireflyClient } from '#services/firefly_client'
import { BudgetStatusService, type BudgetStatus } from '#services/budget_status'
import { Notifier } from '#discord/notifier'
import BudgetAlert from '#models/budget_alert'
import { budgetAlertMessage, type TopExpense } from '#embeds/budget_alert'
import { currentMonth, monthPeriod, today, type Period } from '#lib/period'
import { chartAttachment } from '#charts/renderer'
import { budgetPaceChartConfig, cumulativeByDay } from '#charts/budget_pace'
import type { FileAttachment } from '#types/messages'
import { translator, type Translator } from '#lib/i18n'

export type BudgetLevel = 80 | 100

const TOP_EXPENSES = 3

/**
 * Seuil atteint par un budget (0 si aucun) : 100 dès 100 %, 80 dès 80 %.
 */
export function budgetLevel(status: BudgetStatus): BudgetLevel | 0 {
  if (status.limit <= 0) return 0
  if (status.ratio >= 1) return 100
  if (status.ratio >= 0.8) return 80
  return 0
}

/**
 * F2 — alertes de budget 80 % / 100 %.
 *
 * Une seule alerte par seuil, par budget et par mois (contrainte d'unicité de
 * `budget_alerts`). Un budget qui passe directement à 100 % enregistre aussi
 * le seuil 80 pour ne pas recevoir d'alerte orange ensuite.
 */
@inject()
export default class BudgetAlerts {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly budgetStatus: BudgetStatusService,
    private readonly notifier: Notifier
  ) {}

  /** Renvoie le nombre d'alertes postées. */
  async run(): Promise<number> {
    const month = currentMonth()
    // Comme le script d'origine : du 1er du mois à aujourd'hui.
    const period: Period = { start: monthPeriod(month).start, end: today() }
    const statuses = await this.budgetStatus.compute(period)

    const tr = await translator()
    let sent = 0
    for (const status of statuses) {
      const level = budgetLevel(status)
      if (!level) continue
      // Passage direct à 100 % : le seuil 80 est marqué d'abord, pour qu'une
      // erreur entre les deux écritures ne laisse jamais 100 sans alerte.
      if (level === 100) await BudgetAlert.record(status.id, month, 80)
      if (!(await BudgetAlert.record(status.id, month, level))) continue

      try {
        const { top, chart } = await this.details(status, period, month, tr)
        await this.notifier.send(budgetAlertMessage(status, level, month, top, tr, chart))
        sent++
      } catch (error) {
        // Échec d'envoi : on libère le seuil pour que le prochain passage réessaie.
        await BudgetAlert.query()
          .where('budget_id', status.id)
          .where('month', month)
          .where('level', level)
          .delete()
        throw error
      }
    }
    return sent
  }

  /**
   * Plus grosses dépenses du mois et graphique du rythme de dépense
   * (une seule lecture des transactions du budget).
   */
  private async details(
    status: BudgetStatus,
    period: Period,
    month: string,
    tr: Translator
  ): Promise<{ top: TopExpense[]; chart: FileAttachment | null }> {
    const transactions = await this.firefly.listBudgetTransactions(status.id, {
      type: 'withdrawal',
      ...period,
    })
    const expenses = transactions.map((t) => ({
      date: t.date,
      description: t.description,
      amount: Math.abs(Number.parseFloat(t.amount)),
    }))
    const top = [...expenses].sort((a, b) => b.amount - a.amount).slice(0, TOP_EXPENSES)
    const chart = await chartAttachment(
      `rythme-${status.id}.png`,
      budgetPaceChartConfig({
        month,
        limit: status.limit,
        cumulative: cumulativeByDay(expenses, month, period.end),
        tr,
      })
    )
    return { top, chart }
  }
}
