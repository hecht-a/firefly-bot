import db from '@adonisjs/lucid/services/db'
import { DbCheck } from '@adonisjs/lucid/database'
import { HealthChecks } from '@adonisjs/core/health'
import { DiscordCheck, FireflyCheck } from '#services/health_checks'

/**
 * Health checks exposés sur `/health` (healthcheck Docker).
 * Firefly est mis en cache 30 s pour ne pas le solliciter à chaque sonde.
 */
export const healthChecks = new HealthChecks().register([
  new DbCheck(db.connection()),
  new DiscordCheck(),
  new FireflyCheck().cacheFor('30 seconds'),
])
