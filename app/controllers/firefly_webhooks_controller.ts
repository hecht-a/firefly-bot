import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import { fireflyWebhookValidator } from '#validators/firefly_webhook'
import { TransactionQueue } from '#services/transaction_queue'

const JOURNAL_ID = /^\d+$/

/**
 * Réception des webhooks Firefly (signature vérifiée par le middleware).
 * Chaque retrait créé est mis en file ; l'analyse se fait 30 s plus tard.
 */
export default class FireflyWebhooksController {
  @inject()
  async store({ request, response, logger }: HttpContext, queue: TransactionQueue) {
    const payload = await request.validateUsing(fireflyWebhookValidator)
    if (payload.trigger !== 'STORE_TRANSACTION') {
      return response.accepted({ queued: 0 })
    }

    const journalIds = payload.content.transactions
      .filter((t) => t.type === 'withdrawal')
      .map((t) => String(t.transaction_journal_id))
      .filter((id) => JOURNAL_ID.test(id))

    for (const journalId of journalIds) await queue.enqueue(journalId)
    logger.debug({ journalIds }, 'webhook Firefly mis en file')
    return response.accepted({ queued: journalIds.length })
  }
}
