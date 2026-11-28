import env from '#start/env'
import app from '@adonisjs/core/services/app'
import { defineConfig } from '@adonisjs/lucid'

/**
 * Une seule base SQLite (fichier dans le volume `./data`), pour l'état du bot :
 * journaux déjà vus, alertes déjà envoyées, messages Discord liés aux transactions.
 */
const dbConfig = defineConfig({
  connection: 'sqlite',

  connections: {
    sqlite: {
      client: 'better-sqlite3',
      connection: {
        filename: app.makePath(env.get('DB_PATH')),
      },
      useNullAsDefault: true,
      /**
       * Deux process (serveur + worker) partagent le fichier : WAL pour les
       * lectures concurrentes, busy_timeout pour attendre le verrou d'écriture.
       */
      pool: {
        afterCreate: (connection: any, done: (error: Error | null, connection: any) => void) => {
          connection.pragma('journal_mode = WAL')
          connection.pragma('busy_timeout = 5000')
          done(null, connection)
        },
      },
      migrations: {
        naturalSort: true,
        paths: ['database/migrations'],
      },
      schemaGeneration: {
        enabled: false,
      },
    },
  },
})

export default dbConfig
