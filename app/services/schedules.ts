import env from '#start/env'
import ScheduledTaskJob from '#jobs/scheduled_task_job'
import type { BotSettings, ScheduledTask } from '#settings/schema'

/**
 * Identifiants fixes des tâches planifiées : réenregistrer met à jour
 * l'expression cron sans créer de doublon.
 */
export const SCHEDULE_IDS: Record<ScheduledTask, string> = {
  check: 'check-hourly',
  triage: 'triage-weekly',
  monthlyReport: 'report-monthly',
  consentReminder: 'consent-daily',
}

/**
 * Enregistre (ou met à jour) le planning depuis les réglages. Appelé au
 * démarrage du serveur et après un `/config horaire`. Le worker l'exécute.
 */
export async function registerSchedules(schedule: BotSettings['schedule']): Promise<void> {
  const timezone = env.get('TZ')
  for (const task of Object.keys(SCHEDULE_IDS) as ScheduledTask[]) {
    await ScheduledTaskJob.schedule({ task })
      .id(SCHEDULE_IDS[task])
      .cron(schedule[task])
      .timezone(timezone)
      .run()
  }
}
