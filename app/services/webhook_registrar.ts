import { inject } from '@adonisjs/core'
import logger from '@adonisjs/core/services/logger'
import botConfig from '#config/bot'
import { FireflyClient } from '#services/firefly_client'
import { storeWebhookSecret } from '#services/webhook_secret'
import type { Resource, Webhook } from '#types/firefly'

const WEBHOOK_TITLE = 'firefly-bot'

/**
 * Crée au démarrage le webhook Firefly `STORE_TRANSACTION` s'il n'existe pas,
 * et mémorise son secret HMAC (généré par Firefly). Le secret n'est jamais loggé.
 */
@inject()
export class WebhookRegistrar {
  constructor(private readonly firefly: FireflyClient) {}

  async ensure(): Promise<void> {
    const url = botConfig.firefly.webhookUrl
    const webhooks = await this.firefly.listWebhooks()
    let webhook = webhooks.find((w) => w.attributes.url === url)

    if (webhook) {
      if (!webhook.attributes.active) {
        logger.warn({ id: webhook.id }, 'le webhook Firefly du bot est désactivé')
      }
    } else {
      webhook = await this.firefly.createWebhook({
        title: WEBHOOK_TITLE,
        url,
        active: true,
        triggers: ['STORE_TRANSACTION'],
        responses: ['TRANSACTIONS'],
        deliveries: ['JSON'],
      })
      logger.info({ id: webhook.id }, 'webhook Firefly créé')
    }

    const secret = await this.secretOf(webhook)
    if (secret) {
      await storeWebhookSecret(secret)
    } else {
      logger.warn({ id: webhook.id }, 'secret du webhook Firefly introuvable')
    }
  }

  private async secretOf(webhook: Resource<Webhook>): Promise<string | null> {
    if (webhook.attributes.secret) return webhook.attributes.secret
    const fresh = await this.firefly.getWebhook(webhook.id)
    return fresh.attributes.secret ?? null
  }
}
