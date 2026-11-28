import { defineConfig, drivers } from '@adonisjs/queue'

/**
 * File de jobs stockée dans SQLite (pas de Redis).
 * Le worker tourne dans un process séparé : `node ace queue:work`
 * (service `firefly-bot-worker` du compose), qui exécute aussi le planning.
 */
export default defineConfig({
  default: 'database',

  adapters: {
    database: drivers.database(),
    sync: drivers.sync(),
  },

  worker: {
    // SQLite sérialise les écritures : inutile de paralléliser davantage.
    concurrency: 2,
    idleDelay: '2s',
  },

  locations: ['./app/jobs/**/*.{ts,js}'],
})
