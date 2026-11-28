import { BaseCommand, args } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import MonthlyReport from '#features/monthly_report'
import { Notifier } from '#discord/notifier'
import { currentMonth, isValidMonth, previousMonth } from '#lib/period'

export default class FireflyReport extends BaseCommand {
  static commandName = 'firefly:report'
  static description = 'Rapport mensuel (F5) posté dans #rapports'
  static options: CommandOptions = { startApp: true }

  @args.string({ description: 'Mois AAAA-MM (défaut : mois précédent)', required: false })
  declare month?: string

  async run() {
    const month = this.month ?? previousMonth(currentMonth())
    if (!isValidMonth(month)) {
      this.logger.error('mois attendu au format AAAA-MM')
      this.exitCode = 1
      return
    }
    const report = await this.app.container.make(MonthlyReport)
    const notifier = await this.app.container.make(Notifier)
    await notifier.send(await report.build(month))
    this.logger.success(`rapport ${month} posté`)
  }
}
