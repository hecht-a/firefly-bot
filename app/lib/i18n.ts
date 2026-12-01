import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import i18nManager from '@adonisjs/i18n/services/main'
import type { I18n } from '@adonisjs/i18n'
import { DEFAULT_SETTINGS, LOCALES, type Locale } from '#settings/schema'
import { SettingsService } from '#services/settings_service'

/**
 * Traducteur d'un message Discord : textes (`t`) et formats dépendant de la
 * langue et de la devise. Les builders purs le reçoivent en paramètre ;
 * seules les fonctionnalités (async) le créent via `translator()`.
 */
export interface Translator {
  readonly locale: Locale
  /** Code ISO 4217 des montants (`EUR`). */
  readonly currency: string
  readonly i18n: I18n
  /** Message de `resources/lang/<langue>/<fichier>.json`, clé `fichier.cle`. */
  t(key: string, data?: Record<string, unknown>): string
  /** Montant (`1 234,56 €` / `€1,234.56`). */
  money(amount: number | string): string
  /** Montant arrondi à l'unité, pour les axes des graphiques (`1 235 €`). */
  moneyTick(amount: number | string): string
  /** Pourcentage à partir d'un ratio (`45,2 %` / `45.2%`). */
  percent(ratio: number): string
  /** Pourcentage entier signé (`+25 %` / `+25%`), tel quel (pas de séparateur de milliers). */
  signedPercent(value: number): string
  /** Date courte (`05/10/2026` / `Oct 5, 2026`) à partir d'une date ISO. */
  date(iso: string): string
  /** Mois (`octobre 2026` / `October 2026`) à partir de `AAAA-MM`. */
  month(month: string): string
  /** Mois court des graphiques (`nov. 26` / `Nov 26`) à partir de `AAAA-MM` ou d'une date ISO. */
  shortMonth(value: string): string
}

/** Formats de date courte par langue (le français reste `JJ/MM/AAAA`). */
const DATE_FORMATS: Record<Locale, Intl.DateTimeFormatOptions> = {
  fr: { day: '2-digit', month: '2-digit', year: 'numeric' },
  en: { day: 'numeric', month: 'short', year: 'numeric' },
}

/**
 * Intl insère des espaces insécables (U+202F / U+00A0) : normalisés en espace
 * simple pour un rendu homogène dans Discord (`\s` couvre les deux).
 */
function plainSpaces(text: string): string {
  return text.replace(/\s/g, ' ')
}

function toNumber(value: number | string): number {
  const n = typeof value === 'string' ? Number.parseFloat(value) : value
  return Number.isFinite(n) ? n : 0
}

/** Mois `AAAA-MM` (ou date ISO) → date UTC du 15, sans effet de fuseau. */
function midMonth(value: string): Date {
  const [year, month] = value.slice(0, 7).split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, 15))
}

export function isLocale(value: unknown): value is Locale {
  return LOCALES.includes(value as Locale)
}

/**
 * Traducteur pour une langue et une devise données (synchrone, sans base).
 */
export function createTranslator(
  locale: Locale = DEFAULT_SETTINGS.locale,
  currency: string = DEFAULT_SETTINGS.currency
): Translator {
  const i18n = i18nManager.locale(locale)
  const decimal = (value: number, digits: number) => {
    const fixed = value.toFixed(digits)
    return locale === 'fr' ? fixed.replace('.', ',') : fixed
  }
  const percentOf = (value: string) => i18n.t('common.percent', { value })

  return {
    locale,
    currency,
    i18n,
    t: (key, data) => i18n.t(key, data),
    money: (amount) => plainSpaces(i18n.formatCurrency(toNumber(amount), { currency })),
    moneyTick: (amount) =>
      plainSpaces(
        i18n.formatCurrency(Math.round(toNumber(amount)), {
          currency,
          minimumFractionDigits: 0,
          maximumFractionDigits: 0,
        })
      ),
    percent: (ratio) => percentOf(decimal(ratio * 100, 1)),
    signedPercent: (value) => percentOf(`${value > 0 ? '+' : ''}${value}`),
    date: (iso) =>
      plainSpaces(
        i18n.formatDate(new Date(iso), {
          ...DATE_FORMATS[locale],
          timeZone: process.env.TZ ?? 'Europe/Paris',
        })
      ),
    month: (month) =>
      i18n.formatDate(midMonth(month), { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    shortMonth: (value) =>
      plainSpaces(
        i18n.formatDate(midMonth(value), { month: 'short', year: '2-digit', timeZone: 'UTC' })
      ),
  }
}

/**
 * Traducteur de la langue et de la devise configurées (`/config language`,
 * `/config currency`). Réglages illisibles (base indisponible) : valeurs par
 * défaut, pour qu'un message d'erreur parte quand même.
 */
export async function translator(): Promise<Translator> {
  try {
    const settings = await (await app.container.make(SettingsService)).all()
    return createTranslator(
      isLocale(settings.locale) ? settings.locale : DEFAULT_SETTINGS.locale,
      settings.currency || DEFAULT_SETTINGS.currency
    )
  } catch (error) {
    logger.warn({ err: error }, 'réglages de langue illisibles, langue par défaut')
    return createTranslator()
  }
}
