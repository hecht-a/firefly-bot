/**
 * Analyse des libellés bruts du Crédit Agricole.
 *
 * Exemples :
 *  - `PAIEMENT PAR CARTE X3531 CARREFOUR CITY 12/10` → `CARREFOUR CITY`
 *  - `PRELEVEMENT FREE MOBILE` → `FREE MOBILE`
 */

export const RAW_PREFIXES = [
  'PAIEMENT PAR CARTE',
  'PRELEVEMENT',
  'VIREMENT EMIS',
  'VIREMENT EN VOTRE FAVEUR',
  'VIREMENT',
  'REGLEMENT',
  'AVOIR CARTE',
  'COTISATION',
] as const

/**
 * Préfixe des paiements carte, utilisé comme déclencheur `description_starts`
 * des règles (même format que `firefly-notify.py suggest`).
 */
export const CARD_PAYMENT_PREFIX = 'PAIEMENT PAR CARTE'

export type RawPrefix = (typeof RAW_PREFIXES)[number]

const CARD_PATTERN = /^(PAIEMENT PAR CARTE|AVOIR CARTE)\s+X\d{4}\s+/i
const TRAILING_DATE = /\s+\d{2}\/\d{2}(\/\d{2,4})?$/
const MULTI_SPACES = /\s+/g

/**
 * Préfixe bancaire du libellé brut, ou `null` si la description est propre.
 */
export function rawPrefix(description: string): RawPrefix | null {
  const upper = description.trim().toUpperCase()
  return RAW_PREFIXES.find((prefix) => upper.startsWith(prefix)) ?? null
}

/**
 * Vrai si la description est encore un libellé brut de la banque.
 */
export function isRawDescription(description: string): boolean {
  return rawPrefix(description) !== null
}

/**
 * Mot-clé commerçant extrait du libellé brut (sans préfixe, numéro de carte
 * ni date finale). Renvoie la description nettoyée si elle n'est pas brute.
 */
export function extractMerchant(description: string): string {
  let text = description.trim().replace(MULTI_SPACES, ' ')
  if (CARD_PATTERN.test(text)) {
    text = text.replace(CARD_PATTERN, '')
  } else {
    const prefix = rawPrefix(text)
    if (prefix) text = text.slice(prefix.length).trim()
  }
  return text.replace(TRAILING_DATE, '').trim()
}

/**
 * Commerçant d'un paiement carte (`PAIEMENT PAR CARTE X1234 …`), `null` sinon.
 * Équivalent de `merchant()` dans `firefly-notify.py` : sert au tri hebdo.
 */
export function cardMerchant(description: string): string | null {
  const text = description.trim().replace(MULTI_SPACES, ' ')
  if (!/^PAIEMENT PAR CARTE\s+X\d{4}\s+/i.test(text)) return null
  return extractMerchant(text) || null
}

/**
 * Nom propre proposé par défaut : `CARREFOUR CITY` → `Carrefour City`.
 */
export function suggestMerchantName(keyword: string): string {
  return keyword
    .toLowerCase()
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}
