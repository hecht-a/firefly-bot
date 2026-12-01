/**
 * Thème des graphiques : fond et textes des embeds Discord en thème clair
 * (le bot n'a qu'un utilisateur, toujours en clair ; Discord ne transmet pas
 * le thème du client). Couleurs assombries pour rester lisibles sur fond clair.
 */
export const ChartTheme = {
  font: 'Inter',
  background: '#f2f3f5',
  text: '#2e3338',
  muted: '#5c5e66',
  grid: 'rgba(0, 0, 0, 0.08)',
  /** Texte écrit à l'intérieur d'une barre colorée. */
  onBar: '#1e1f22',
  ok: '#2fb380',
  warning: '#e8a317',
  danger: '#e0413a',
  income: '#2fb380',
  expense: '#ef6a55',
  savings: '#c98a0b',
  line: '#3b6fd8',
  /** Catégories (donut) : teintes distinctes, lisibles sur fond clair. */
  palette: ['#3b6fd8', '#2fb380', '#e8a317', '#ef6a55', '#8b5cf6', '#0fa5a0', '#e0559a', '#7c8594'],
} as const

/**
 * Couleur d'une barre de budget selon le seuil atteint.
 */
export function ratioColor(ratio: number): string {
  if (ratio >= 1) return ChartTheme.danger
  if (ratio >= 0.8) return ChartTheme.warning
  return ChartTheme.ok
}

/**
 * Montant arrondi à l'euro pour les axes (`1 234 €`).
 */
export function euroTick(value: number | string): string {
  const n = typeof value === 'string' ? Number.parseFloat(value) : value
  return `${Math.round(n)
    .toLocaleString('fr-FR')
    .replace(/[\u202F\u00A0]/g, ' ')} €`
}

/**
 * Mois court (`nov. 26`) à partir de `AAAA-MM` ou d'une date ISO.
 */
export function shortMonth(value: string): string {
  const [year, month] = value.slice(0, 7).split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, 15)).toLocaleDateString('fr-FR', {
    month: 'short',
    year: '2-digit',
    timeZone: 'UTC',
  })
}
