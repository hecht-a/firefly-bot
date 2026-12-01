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
import { registerSchedulesSafely } from '#services/schedules'
import { CategoryBootstrap } from '#services/category_bootstrap'

const settings = await app.container.make(SettingsService)
// Première initialisation : reprise des réglages de l'environnement.
await settings.seed()
// Première initialisation des catégories en base (ancien fichier, Firefly ou liste générique).
const bootstrap = await app.container.make(CategoryBootstrap)
await bootstrap
  .run()
  .catch((error) =>
    app.container
      .make('logger')
      .then((l) => l.error({ err: error }, 'initialisation des catégories impossible'))
  )
await registerSchedulesSafely(await settings.get('schedule'))
