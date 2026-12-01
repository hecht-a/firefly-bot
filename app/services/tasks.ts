import app from '@adonisjs/core/services/app'
import Check from '#features/check'
import Triage from '#features/triage'
import MonthlyReport from '#features/monthly_report'
import ConsentReminder from '#features/consent_reminder'
import Advice from '#features/advice'
import Proposals from '#features/proposals/proposals'
import { Notifier } from '#discord/notifier'
import { WebhookRegistrar } from '#services/webhook_registrar'
import { ErrorReporter } from '#services/error_reporter'
import { currentMonth, previousMonth } from '#lib/period'

/**
 * Tâches lançables par le planning (worker), les commandes Ace et les
 * commandes slash : un seul point d'entrée par traitement.
 */
export const TASKS = {
  /** Passage F1 à F3. */
  async check() {
    // Rattrape un webhook absent (Firefly coupé au démarrage) ou un secret régénéré.
    const registrar = await app.container.make(WebhookRegistrar)
    await registrar.ensure().catch(async (error) => {
      const reporter = await app.container.make(ErrorReporter)
      await reporter.report('webhookCheck', error)
    })
    const check = await app.container.make(Check)
    await check.run()
  },

  /** Tri hebdomadaire F4. */
  async triage() {
    const triage = await app.container.make(Triage)
    const notifier = await app.container.make(Notifier)
    await notifier.send(await triage.build())
  },

  /** Rapport F5 du mois précédent (lancé le 1er). */
  async monthlyReport() {
    const report = await app.container.make(MonthlyReport)
    const notifier = await app.container.make(Notifier)
    await notifier.send(await report.build(previousMonth(currentMonth())))
  },

  /** Rappel d'expiration du consentement bancaire (F7). */
  async consentReminder() {
    const reminder = await app.container.make(ConsentReminder)
    await reminder.run()
  },

  /** Clôture des fils `/advice` sans message depuis 24 h (résumé en notes). */
  async adviceClose() {
    const advice = await app.container.make(Advice)
    await advice.closeInactive()
  },

  /** Propositions d'actions IA en attente depuis 24 h → expirées, boutons retirés. */
  async proposalsExpire() {
    const proposals = await app.container.make(Proposals)
    await proposals.expirePending()
  },
} as const

export type TaskName = keyof typeof TASKS

export async function runTask(name: TaskName): Promise<void> {
  await TASKS[name]()
}
