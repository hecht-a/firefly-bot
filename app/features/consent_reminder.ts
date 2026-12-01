import { inject } from '@adonisjs/core'
import { SettingsService } from '#services/settings_service'
import BotState from '#models/bot_state'
import { Notifier } from '#discord/notifier'
import { daysBetween, today } from '#lib/period'
import { translator, type Translator } from '#lib/i18n'
import { Colors, type OutgoingMessage } from '#types/messages'

/** Le rappel part quand l'expiration est à 10 jours ou moins. */
export const REMINDER_DAYS = 10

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

    await this.notifier.send(
      consentMessage(state, expires, daysBetween(todayDate, expires), await translator())
    )
    await BotState.write(key, todayDate)
    return true
  }
}

/**
 * Rappel (orange) ou alerte d'expiration (rouge) du consentement bancaire.
 */
export function consentMessage(
  state: Exclude<ConsentState, 'ok'>,
  expires: string,
  remaining: number,
  tr: Translator
): OutgoingMessage {
  const expired = state === 'expired'
  const date = tr.date(expires)
  return {
    channel: 'logs',
    embeds: [
      {
        title: expired
          ? tr.t('consent.expired.title')
          : tr.t('consent.expiring.title', { days: remaining }),
        description: expired
          ? tr.t('consent.expired.description', { date })
          : tr.t('consent.expiring.description', { date }),
        color: expired ? Colors.danger : Colors.warning,
        fields: [{ name: tr.t('consent.renewTitle'), value: tr.t('consent.renewSteps') }],
        timestamp: new Date().toISOString(),
      },
    ],
  }
}
