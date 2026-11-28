import env from '#start/env'
import BotState from '#models/bot_state'

const STATE_KEY = 'firefly_webhook_secret'

/**
 * Secret HMAC du webhook Firefly.
 *
 * Firefly génère lui-même le secret à la création du webhook : le bot le lit
 * via l'API au démarrage et le garde en base. `FIREFLY_WEBHOOK_SECRET`, si
 * défini, a priorité (utile pour un webhook créé à la main).
 */
export async function getWebhookSecret(): Promise<string | null> {
  const fromEnv = env.get('FIREFLY_WEBHOOK_SECRET')?.release()
  if (fromEnv) return fromEnv
  return BotState.read(STATE_KEY)
}

export async function storeWebhookSecret(secret: string): Promise<void> {
  await BotState.write(STATE_KEY, secret)
}
