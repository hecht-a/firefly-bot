import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import ScheduledTaskJob from '#jobs/scheduled_task_job'
import { DEFAULT_SETTINGS, type BotSettings, type ScheduledTask } from '#settings/schema'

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

const TASKS = Object.keys(SCHEDULE_IDS) as ScheduledTask[]

async function registerTask(task: ScheduledTask, cron: string): Promise<void> {
  await ScheduledTaskJob.schedule({ task })
    .id(SCHEDULE_IDS[task])
    .cron(cron)
    .timezone(env.get('TZ'))
    .run()
}

/**
 * Enregistre (ou met à jour) le planning depuis les réglages. Appelé après un
 * `/config schedule` : lève une erreur si une expression est refusée.
 * Le worker exécute ensuite les tâches.
 */
export async function registerSchedules(schedule: BotSettings['schedule']): Promise<void> {
  for (const task of TASKS) await registerTask(task, schedule[task])
}

/**
 * Démarrage du serveur : une expression refusée ne doit jamais l'empêcher de
 * démarrer (sinon plus de Discord pour la corriger). La tâche concernée
 * reprend son horaire par défaut, avec un log ; les autres ne sont pas touchées.
 */
export async function registerSchedulesSafely(schedule: BotSettings['schedule']): Promise<void> {
  for (const task of TASKS) {
    try {
      await registerTask(task, schedule[task])
    } catch (error) {
      logger.error({ err: error, task, cron: schedule[task] }, 'horaire refusé, défaut utilisé')
      await registerTask(task, DEFAULT_SETTINGS.schedule[task]).catch((err) =>
        logger.error({ err, task }, 'horaire par défaut impossible à enregistrer')
      )
    }
  }
}
