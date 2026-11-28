import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import Check from '#features/check'

export default class FireflyCheck extends BaseCommand {
  static commandName = 'firefly:check'
  static description = 'Passage F1 à F3 : nouvelles transactions, budgets, abonnements'
  static options: CommandOptions = { startApp: true }

  async run() {
    const check = await this.app.container.make(Check)
    const summary = await check.run()
    this.logger.info(
      `transactions: ${summary.transactions}, budgets: ${summary.budgets}, abonnements: ${summary.bills}`
    )
    if (summary.failures.length) {
      this.logger.error(`étapes en échec : ${summary.failures.join(', ')}`)
      this.exitCode = 1
    }
  }
}
