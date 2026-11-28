import type { ApplicationService } from '@adonisjs/core/types'
import { WebhookRegistrar } from '#services/webhook_registrar'
import { ErrorReporter } from '#services/error_reporter'

/**
 * Serveur uniquement : s'assure que le webhook Firefly existe.
 * Lancé sans attendre (le client réessaie avec backoff) ; un échec est
 * signalé mais ne fait pas tomber le serveur, le passage horaire couvre.
 */
export default class WebhookProvider {
  constructor(protected app: ApplicationService) {}

  async ready() {
    const registrar = await this.app.container.make(WebhookRegistrar)
    const reporter = await this.app.container.make(ErrorReporter)
    registrar.ensure().catch((error) => reporter.report('Enregistrement du webhook Firefly', error))
  }
}
