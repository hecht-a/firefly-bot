import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import { runTask } from '#services/tasks'

export default class FireflyTriage extends BaseCommand {
  static commandName = 'firefly:triage'
  static description = 'Tri hebdomadaire (F4), posté dans #finances'
  static options: CommandOptions = { startApp: true }

  async run() {
    await runTask('triage')
    this.logger.success('tri posté')
  }
}
