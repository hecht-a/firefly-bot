import app from '@adonisjs/core/services/app'
import { defineConfig, formatters, loaders } from '@adonisjs/i18n'

/**
 * Traductions des messages Discord (`resources/lang/<langue>/*.json`,
 * syntaxe ICU). La langue affichée est le réglage à chaud `locale`
 * (`/config language`), lu par `translator()` (app/lib/i18n.ts).
 */
const i18nConfig = defineConfig({
  defaultLocale: 'fr',
  supportedLocales: ['fr', 'en'],
  // Clé absente en anglais : le texte français plutôt qu'un message d'erreur.
  fallbackLocales: { en: 'fr' },
  formatter: formatters.icu(),
  loaders: [loaders.fs({ location: app.languageFilesPath() })],
})

export default i18nConfig
