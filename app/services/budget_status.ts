import { inject } from '@adonisjs/core'
import { FireflyClient } from '#services/firefly_client'
import type { Period } from '#lib/period'

export interface BudgetStatus {
  id: string
  name: string
  /** Dépensé sur la période (positif). */
  spent: number
  /** Somme des limites de la période, 0 si aucune. */
  limit: number
  /** spent / limit, 0 si aucune limite. */
  ratio: number
}

/**
 * État des budgets actifs sur une période, calculé comme `firefly-notify.py alerts` :
 * dépensé = somme des `spent[].sum` du budget, limite = somme des limites.
 */
@inject()
export class BudgetStatusService {
  constructor(private readonly firefly: FireflyClient) {}

  async compute(period: Period): Promise<BudgetStatus[]> {
    const allBudgets = await this.firefly.listBudgets(period)
    const budgets = allBudgets.filter((b) => b.attributes.active)
    return Promise.all(
      budgets.map(async (budget) => {
        const spent = (budget.attributes.spent ?? []).reduce(
          (sum, entry) => sum + Math.abs(Number.parseFloat(entry.sum)),
          0
        )
        const limits = await this.firefly.listBudgetLimits(budget.id, period)
        const limit = limits.reduce((sum, l) => sum + Number.parseFloat(l.attributes.amount), 0)
        return {
          id: budget.id,
          name: budget.attributes.name,
          spent,
          limit,
          ratio: limit > 0 ? spent / limit : 0,
        }
      })
    )
  }
}
