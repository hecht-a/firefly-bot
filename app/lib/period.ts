/**
 * Manipulation des périodes (mois, fenêtres glissantes) dans le fuseau du bot.
 * Toutes les dates renvoyées sont au format `AAAA-MM-JJ` attendu par Firefly.
 */

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/
const DAY_MS = 24 * 60 * 60 * 1000

export interface Period {
  start: string
  end: string
}

export function toIsoDate(date: Date): string {
  return date.toLocaleDateString('sv-SE', { timeZone: process.env.TZ ?? 'Europe/Paris' })
}

/**
 * Date du jour `AAAA-MM-JJ` dans le fuseau `TZ`.
 */
export function today(now: Date = new Date()): string {
  return toIsoDate(now)
}

export function isValidMonth(month: string): boolean {
  return MONTH_PATTERN.test(month)
}

/**
 * Mois courant `AAAA-MM`.
 */
export function currentMonth(now: Date = new Date()): string {
  return today(now).slice(0, 7)
}

/**
 * Mois précédent `AAAA-MM`.
 */
export function previousMonth(month: string): string {
  const [year, m] = month.split('-').map(Number)
  return new Date(Date.UTC(year, m - 2, 1)).toISOString().slice(0, 7)
}

/**
 * Premier et dernier jour d'un mois `AAAA-MM`.
 */
export function monthPeriod(month: string): Period {
  const [year, m] = month.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, m, 0)).getUTCDate()
  return { start: `${month}-01`, end: `${month}-${String(lastDay).padStart(2, '0')}` }
}

/**
 * Fenêtre des `days` derniers jours, aujourd'hui inclus.
 */
export function lastDays(days: number, now: Date = new Date()): Period {
  return { start: toIsoDate(new Date(now.getTime() - days * DAY_MS)), end: toIsoDate(now) }
}

/**
 * Ajoute `days` jours à une date `AAAA-MM-JJ`.
 */
export function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/**
 * Nombre de jours entiers entre deux dates `AAAA-MM-JJ` (b - a).
 */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / DAY_MS)
}
