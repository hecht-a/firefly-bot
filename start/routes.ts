/*
|--------------------------------------------------------------------------
| Routes
|--------------------------------------------------------------------------
|
| Serveur interne uniquement (réseau Docker firefly_firefly_iii) : aucun port
| publié sur l'hôte, pas de route Traefik.
|
*/

import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'

const FireflyWebhooksController = () => import('#controllers/firefly_webhooks_controller')
const HealthChecksController = () => import('#controllers/health_checks_controller')

router.get('/health', [HealthChecksController])

router
  .post('/webhooks/firefly', [FireflyWebhooksController, 'store'])
  .use(middleware.verifyFireflySignature())
