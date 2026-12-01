import { inject } from '@adonisjs/core'
import TransactionAlerts from '#features/transaction_alerts'
import BudgetAlerts from '#features/budget_alerts'
import BillAlerts from '#features/bill_alerts'
import { ErrorReporter } from '#services/error_reporter'
import { translator } from '#lib/i18n'

export interface CheckSummary {
  transactions: number
  budgets: number
  bills: number
  /** Étapes en échec, libellés traduits. */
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

    const steps: [keyof Omit<CheckSummary, 'failures'>, () => Promise<number>][] = [
      ['transactions', () => this.transactions.runPass()],
      ['budgets', () => this.budgets.run()],
      ['bills', () => this.bills.run()],
    ]

    for (const [key, step] of steps) {
      try {
        summary[key] = await step()
      } catch (error) {
        const label = (await translator()).t(`check.steps.${key}`)
        summary.failures.push(label)
        await this.reporter.report('checkStep', error, { step: label })
      }
    }
    return summary
  }
}
