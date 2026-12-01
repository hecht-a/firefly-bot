/*
|--------------------------------------------------------------------------
| Planning
|--------------------------------------------------------------------------
|
| Enregistré par le serveur au démarrage depuis les réglages (`/config
| horaire`), exécuté par le worker (`node ace queue:work`). Fuseau : TZ.
|
*/

import app from '@adonisjs/core/services/app'
import { SettingsService } from '#services/settings_service'
import { registerSchedules } from '#services/schedules'

const settings = await app.container.make(SettingsService)
// Première initialisation : reprise des réglages de l'environnement.
await settings.seed()
await registerSchedules(await settings.get('schedule'))
