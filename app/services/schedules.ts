import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import ScheduledTaskJob from '#jobs/scheduled_task_job'
import type { TaskName } from '#services/tasks'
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

/**
 * Tâches internes à horaire fixe (non réglables avec `/config schedule`).
 */
export const INTERNAL_SCHEDULES = {
  /** Clôture des fils `/advice` inactifs depuis 24 h. */
  adviceClose: { id: 'advice-close-hourly', cron: '23 * * * *' },
  /** Expiration des propositions d'actions IA (24 h). */
  proposalsExpire: { id: 'proposals-expire-hourly', cron: '41 * * * *' },
} as const satisfies Partial<Record<TaskName, { id: string; cron: string }>>

async function registerTask(task: ScheduledTask, cron: string): Promise<void> {
  await registerJob(task, SCHEDULE_IDS[task], cron)
}

async function registerJob(task: TaskName, id: string, cron: string): Promise<void> {
  await ScheduledTaskJob.schedule({ task }).id(id).cron(cron).timezone(env.get('TZ')).run()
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
  for (const [task, { id, cron }] of Object.entries(INTERNAL_SCHEDULES)) {
    await registerJob(task as TaskName, id, cron).catch((err) =>
      logger.error({ err, task }, 'tâche interne impossible à planifier')
    )
  }
}
