import { Colors, type Embed, type InteractionResult } from '#types/messages'
import type { AutocompleteChoice } from '#discord/types'

/** Limites Discord. */
export const LIMITS = {
  choices: 25,
  choiceLength: 100,
  description: 4096,
  fieldValue: 1024,
  embeds: 10,
} as const

/**
 * Réponse éphémère orange (saisie refusée, erreur métier).
 */
export function warningReply(text: string): InteractionResult {
  return {
    type: 'reply',
    ephemeral: true,
    message: { embeds: [{ description: `⚠️ ${text}`, color: Colors.warning }] },
  }
}

export function embedsReply(embeds: Embed[]): InteractionResult {
  return { type: 'reply', message: { embeds } }
}

/**
 * Coupe un texte à `max` caractères (points de suspension inclus).
 */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/**
 * Choix d'autocomplétion filtrés par la saisie (insensible à la casse),
 * 25 au plus, libellés et valeurs bornés à 100 caractères.
 */
export function filterChoices(
  items: { name: string; value: string }[],
  search: string
): AutocompleteChoice[] {
  const wanted = search.trim().toLowerCase()
  return items
    .filter((item) => item.name.toLowerCase().includes(wanted))
    .filter((item) => item.value.length <= LIMITS.choiceLength)
    .slice(0, LIMITS.choices)
    .map((item) => ({
      name: truncate(item.name, LIMITS.choiceLength),
      value: item.value,
    }))
}

/**
 * Regroupe des lignes en descriptions d'embeds de 4096 caractères au plus.
 */
export function paginateLines(lines: string[], max = LIMITS.description): string[] {
  const pages: string[] = []
  let current = ''
  for (const raw of lines) {
    const line = truncate(raw, max)
    const next = current ? `${current}\n${line}` : line
    if (next.length > max) {
      pages.push(current)
      current = line
    } else {
      current = next
    }
  }
  if (current) pages.push(current)
  return pages
}
