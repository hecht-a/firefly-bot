/**
 * Données envoyées à l'IA : jamais de numéro de carte ni d'IBAN (cahier des
 * charges « Conseils IA »). Les libellés bancaires en contiennent parfois.
 */

/** Numéro de carte masqué des libellés (`X1234`). */
const MASKED_CARD = /\bX\d{4}\b/gi
/** Candidat IBAN : 2 lettres, 2 chiffres, puis des groupes de 4 (espaces permis). */
const IBAN_CANDIDATE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/gi
/** Numéro de carte complet (13 à 19 chiffres, espaces ou tirets permis). */
const CARD_NUMBER = /\b\d(?:[ -]?\d){12,18}\b/g
const MIN_IBAN_DIGITS = 10
const MULTI_SPACES = /\s{2,}/g

/**
 * Retire numéros de carte et IBAN d'un texte, et les chevrons qui pourraient
 * imiter les balises du prompt (`</transaction>`).
 */
export function redact(text: string): string {
  return text
    .replace(MASKED_CARD, '')
    .replace(IBAN_CANDIDATE, (match) =>
      (match.match(/\d/g) ?? []).length >= MIN_IBAN_DIGITS ? '[IBAN]' : match
    )
    .replace(CARD_NUMBER, '[n°]')
    .replace(/[<>]/g, '')
    .replace(MULTI_SPACES, ' ')
    .trim()
}

/**
 * Coupe un texte à `max` caractères sur une fin de ligne (ou un espace),
 * pour ne pas laisser un mot ou une puce à moitié.
 */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text
  const head = text.slice(0, max - 1)
  const lineBreak = head.lastIndexOf('\n')
  const cut = lineBreak >= max / 2 ? lineBreak : head.lastIndexOf(' ')
  return `${(cut > 0 ? head.slice(0, cut) : head).trimEnd()}…`
}
