/**
 * Formatage français fixe (commandes Ace, compatibilité). Les messages
 * Discord passent par les formateurs localisés de `#lib/i18n`.
 */

const euroFormatter = new Intl.NumberFormat('fr-FR', {
  style: 'currency',
  currency: 'EUR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/**
 * Montant au format `1 234,56 €`.
 * Intl insère des espaces insécables (U+202F / U+00A0) : on les normalise
 * en espace simple pour un rendu homogène dans Discord.
 */
export function formatEuro(amount: number | string): string {
  const value = typeof amount === 'string' ? Number.parseFloat(amount) : amount
  return euroFormatter.format(Number.isFinite(value) ? value : 0).replace(/[\u202F\u00A0]/g, ' ')
}

/**
 * Variation signée (`+12,3 %`, `-4,0 %`), ou `n/a` si la base est nulle.
 */
export function formatPercentChange(current: number, previous: number): string {
  if (previous === 0) return 'n/a'
  const change = ((current - previous) / Math.abs(previous)) * 100
  const sign = change > 0 ? '+' : ''
  return `${sign}${change.toFixed(1).replace('.', ',')} %`
}

/**
 * Pourcentage simple (`45,2 %`) à partir d'un ratio.
 */
export function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1).replace('.', ',')} %`
}

/**
 * Barre de progression texte pour les embeds.
 */
export function progressBar(ratio: number, size = 10): string {
  const clamped = Math.max(0, Math.min(1, ratio))
  const filled = Math.round(clamped * size)
  return '█'.repeat(filled) + '░'.repeat(size - filled)
}

/**
 * Date `JJ/MM/AAAA` à partir d'une date ISO.
 */
export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('fr-FR', {
    timeZone: process.env.TZ ?? 'Europe/Paris',
  })
}

/**
 * Nom du mois en français (`octobre 2026`) à partir de `2026-10`.
 */
export function formatMonth(month: string): string {
  const [year, m] = month.split('-').map(Number)
  return new Date(Date.UTC(year, m - 1, 15)).toLocaleDateString('fr-FR', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

/**
 * Coupe un texte pour respecter les limites de longueur de Discord.
 */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}
