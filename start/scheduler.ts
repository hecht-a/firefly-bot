/*
|--------------------------------------------------------------------------
| Planning
|--------------------------------------------------------------------------
|
| Enregistré par le serveur au démarrage (identifiants fixes : idempotent),
| exécuté par le worker (`node ace queue:work`). Fuseau : TZ (Europe/Paris).
|
*/

import env from '#start/env'
import ScheduledTaskJob from '#jobs/scheduled_task_job'

const timezone = env.get('TZ')

// Filet de sécurité F1 à F3 : toutes les heures.
await ScheduledTaskJob.schedule({ task: 'check' })
  .id('check-hourly')
  .cron('7 * * * *')
  .timezone(timezone)
  .run()

// Tri hebdomadaire : dimanche 10:12.
await ScheduledTaskJob.schedule({ task: 'triage' })
  .id('triage-weekly')
  .cron('12 10 * * 0')
  .timezone(timezone)
  .run()

// Rapport mensuel : le 1er à 08:40.
await ScheduledTaskJob.schedule({ task: 'monthlyReport' })
  .id('report-monthly')
  .cron('40 8 1 * *')
  .timezone(timezone)
  .run()

// Rappel de consentement bancaire : vérifié chaque jour à 09:00.
await ScheduledTaskJob.schedule({ task: 'consentReminder' })
  .id('consent-daily')
  .cron('0 9 * * *')
  .timezone(timezone)
  .run()
