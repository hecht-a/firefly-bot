import { inject } from '@adonisjs/core'
import TransactionAlerts from '#features/transaction_alerts'
import BudgetAlerts from '#features/budget_alerts'
import BillAlerts from '#features/bill_alerts'
import { ErrorReporter } from '#services/error_reporter'

export interface CheckSummary {
  transactions: number
  budgets: number
  bills: number
  failures: string[]
}

/**
 * Un passage complet F1 à F3 : transactions des 7 derniers jours, seuils de
 * budget, abonnements. Chaque étape est indépendante : une erreur n'empêche
 * pas les suivantes.
 */
@inject()
export default class Check {
  constructor(
    private readonly transactions: TransactionAlerts,
    private readonly budgets: BudgetAlerts,
    private readonly bills: BillAlerts,
    private readonly reporter: ErrorReporter
  ) {}

  async run(): Promise<CheckSummary> {
    const summary: CheckSummary = { transactions: 0, budgets: 0, bills: 0, failures: [] }

    const steps: [keyof Omit<CheckSummary, 'failures'>, string, () => Promise<number>][] = [
      ['transactions', 'Nouvelles transactions', () => this.transactions.runPass()],
      ['budgets', 'Alertes de budget', () => this.budgets.run()],
      ['bills', 'Alertes d’abonnements', () => this.bills.run()],
    ]

    for (const [key, label, step] of steps) {
      try {
        summary[key] = await step()
      } catch (error) {
        summary.failures.push(label)
        await this.reporter.report(`Passage : ${label}`, error)
      }
    }
    return summary
  }
}
