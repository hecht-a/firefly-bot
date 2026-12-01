/**
 * Analyse des libellés bruts de la banque (préfixes par défaut : format Crédit Agricole ;
 * configurables avec /config prefixes).
 *
 * Exemples :
 *  - `PAIEMENT PAR CARTE X1234 CARREFOUR CITY 12/10` → `CARREFOUR CITY`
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
export function rawPrefix(
  description: string,
  prefixes: readonly string[] = RAW_PREFIXES
): string | null {
  const upper = description.trim().toUpperCase()
  // Le plus long d'abord : « VIREMENT EMIS » avant « VIREMENT ».
  const sorted = [...prefixes].sort((a, b) => b.length - a.length)
  return sorted.find((prefix) => upper.startsWith(prefix.toUpperCase())) ?? null
}

/**
 * Vrai si la description est encore un libellé brut de la banque.
 */
export function isRawDescription(
  description: string,
  prefixes: readonly string[] = RAW_PREFIXES
): boolean {
  return rawPrefix(description, prefixes) !== null
}

/**
 * Mot-clé commerçant extrait du libellé brut (sans préfixe, numéro de carte
 * ni date finale). Renvoie la description nettoyée si elle n'est pas brute.
 */
export function extractMerchant(
  description: string,
  prefixes: readonly string[] = RAW_PREFIXES
): string {
  let text = description.trim().replace(MULTI_SPACES, ' ')
  if (CARD_PATTERN.test(text)) {
    text = text.replace(CARD_PATTERN, '')
  } else {
    const prefix = rawPrefix(text, prefixes)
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

/** Destination générique de Firefly : ne désigne aucun commerçant. */
const UNKNOWN_DESTINATION = '(unknown destination)'

/** Champs utiles pour reconnaître un commerçant. */
interface MerchantFields {
  description: string
  destination_name?: string | null
}

function destinationKey(transaction: MerchantFields): string | null {
  const name = transaction.destination_name?.trim().toLowerCase()
  return name && name !== UNKNOWN_DESTINATION ? name : null
}

/**
 * Prédicat « même commerçant que `reference` » : même compte de destination
 * (hors destination inconnue), ou même mot-clé extrait du libellé
 * (`extractMerchant`, insensible à la casse). Les clés de la référence sont
 * calculées une seule fois.
 */
export function sameMerchantAs(
  reference: MerchantFields,
  prefixes?: readonly string[]
): (other: MerchantFields) => boolean {
  const destination = destinationKey(reference)
  const keyword = extractMerchant(reference.description, prefixes).toLowerCase()
  return (other) =>
    (destination !== null && destinationKey(other) === destination) ||
    (keyword !== '' && extractMerchant(other.description, prefixes).toLowerCase() === keyword)
}

/**
 * Nom affichable du commerçant : compte de destination, sinon mot-clé du libellé.
 */
export function merchantLabel(transaction: MerchantFields, prefixes?: readonly string[]): string {
  const destination = transaction.destination_name?.trim()
  if (destination && destination.toLowerCase() !== UNKNOWN_DESTINATION) return destination
  return extractMerchant(transaction.description, prefixes) || transaction.description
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
