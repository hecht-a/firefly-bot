import { inject } from '@adonisjs/core'
import { SettingsService } from '#services/settings_service'
import BotState from '#models/bot_state'
import { Notifier } from '#discord/notifier'
import { daysBetween, today } from '#lib/period'
import { formatDate } from '#lib/format'
import { Colors, type OutgoingMessage } from '#types/messages'

/** Le rappel part quand l'expiration est à 10 jours ou moins. */
export const REMINDER_DAYS = 10

const RENEWAL_STEPS = [
  '1. Ouvre le Data Importer Firefly.',
  '2. Relance la connexion Enable Banking (Crédit Agricole du Nord Est) et valide le consentement dans l’app bancaire.',
  '3. Mets à jour `/import/config.json` si l’identifiant de session change.',
  '4. Reporte la nouvelle date dans la variable `CONSENT_EXPIRES` du bot puis redémarre-le.',
].join('\n')

export type ConsentState = 'ok' | 'expiring' | 'expired'

export function consentState(todayDate: string, expires: string): ConsentState {
  const remaining = daysBetween(todayDate, expires)
  if (remaining < 0) return 'expired'
  if (remaining <= REMINDER_DAYS) return 'expiring'
  return 'ok'
}

/**
 * F7 — rappel avant expiration du consentement bancaire, dans #firefly-logs
 * (notification technique, comme les résultats d'import).
 *
 * Un message par état et par date d'expiration : un rappel (orange) dans les
 * 10 derniers jours, puis une alerte (rouge) une fois expiré.
 */
@inject()
export default class ConsentReminder {
  constructor(
    private readonly notifier: Notifier,
    private readonly settings: SettingsService
  ) {}

  /** Envoie le rappel s'il est dû et pas déjà envoyé ; renvoie vrai si envoyé. */
  async run(): Promise<boolean> {
    const expires = await this.settings.get('consentExpires')
    // Pas de date configurée (banque sans consentement, ou /config consentement vide).
    if (!expires) return false
    const todayDate = today()
    const state = consentState(todayDate, expires)
    if (state === 'ok') return false

    const key = `${state === 'expired' ? 'consent_expired' : 'consent_reminder'}:${expires}`
    if (await BotState.read(key)) return false

    await this.notifier.send(this.message(state, expires, daysBetween(todayDate, expires)))
    await BotState.write(key, todayDate)
    return true
  }

  private message(
    state: Exclude<ConsentState, 'ok'>,
    expires: string,
    remaining: number
  ): OutgoingMessage {
    const expired = state === 'expired'
    return {
      channel: 'logs',
      embeds: [
        {
          title: expired
            ? '🔴 Consentement bancaire expiré'
            : `🟠 Consentement bancaire : expire dans ${remaining} jour${remaining > 1 ? 's' : ''}`,
          description: expired
            ? `Le consentement a expiré le **${formatDate(expires)}** : l’import du soir ne récupère plus rien.`
            : `Le consentement expire le **${formatDate(expires)}**.`,
          color: expired ? Colors.danger : Colors.warning,
          fields: [{ name: 'Pour le renouveler', value: RENEWAL_STEPS }],
          timestamp: new Date().toISOString(),
        },
      ],
    }
  }
}
