import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import ConsentReminder from '#features/consent_reminder'

export default class FireflyConsentReminder extends BaseCommand {
  static commandName = 'firefly:consent-reminder'
  static description = 'Rappel avant expiration du consentement bancaire (F7)'
  static options: CommandOptions = { startApp: true }

  async run() {
    const reminder = await this.app.container.make(ConsentReminder)
    const sent = await reminder.run()
    this.logger.info(sent ? 'rappel envoyé' : 'aucun rappel à envoyer')
  }
}
