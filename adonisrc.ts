import { defineConfig } from '@adonisjs/core/app'

export default defineConfig({
  experimental: {},

  /**
   * Commandes Ace des paquets. Les commandes de l'application sont
   * découvertes automatiquement dans ./commands.
   */
  commands: [
    () => import('@adonisjs/core/commands'),
    () => import('@adonisjs/lucid/commands'),
    () => import('@adonisjs/queue/commands'),
    () => import('@adonisjs/cache/commands'),
  ],

  providers: [
    () => import('@adonisjs/core/providers/app_provider'),
    {
      file: () => import('@adonisjs/core/providers/repl_provider'),
      environment: ['repl', 'test'],
    },
    () => import('@adonisjs/core/providers/vinejs_provider'),
    () => import('@adonisjs/lucid/database_provider'),
    () => import('@adonisjs/queue/queue_provider'),
    () => import('@adonisjs/cache/cache_provider'),
    () => import('@adonisjs/i18n/i18n_provider'),
    () => import('#providers/firefly_provider'),
    {
      file: () => import('#providers/discord_provider'),
      environment: ['web'],
    },
    { file: () => import('#providers/webhook_provider'), environment: ['web'] },
  ],

  preloads: [
    () => import('#start/routes'),
    () => import('#start/kernel'),
    {
      file: () => import('#start/scheduler'),
      environment: ['web'],
    },
  ],

  tests: {
    suites: [
      {
        files: ['tests/unit/**/*.spec.{ts,js}'],
        name: 'unit',
        timeout: 2000,
      },
      {
        files: ['tests/functional/**/*.spec.{ts,js}'],
        name: 'functional',
        timeout: 30000,
      },
    ],
    forceExit: false,
  },

  /**
   * Copiés dans le build : police embarquée pour les graphiques.
   */
  metaFiles: [{ pattern: 'resources/**/*', reloadServer: false }],
})
