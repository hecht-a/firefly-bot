import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { verifySignature } from '#lib/signature'
import { getWebhookSecret } from '#services/webhook_secret'

/**
 * Refuse (401) tout webhook sans signature Firefly valide.
 */
export default class VerifyFireflySignatureMiddleware {
  async handle({ request, response, logger }: HttpContext, next: NextFn) {
    const secret = await getWebhookSecret()
    const raw = request.raw() ?? ''
    if (!secret || !verifySignature(request.header('signature'), secret, raw)) {
      logger.warn('webhook Firefly refusé : signature absente ou invalide')
      return response.unauthorized({ error: 'invalid signature' })
    }
    return next()
  }
}
