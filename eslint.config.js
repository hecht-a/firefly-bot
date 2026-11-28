import { configApp } from '@adonisjs/eslint-config'

export default configApp(
  {
    // Types générés depuis la spec OpenAPI de Firefly (pnpm firefly:types)
    ignores: ['app/types/firefly_api.d.ts', 'openapi/**', 'docs/**'],
  },
  {
    rules: {
      // `(await x()).y` reste lisible ici ; inutile d'imposer une variable intermédiaire.
      '@unicorn/no-await-expression-member': 'off',
    },
  }
)
