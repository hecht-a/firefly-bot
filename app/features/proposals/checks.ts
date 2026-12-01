import { clip } from '#lib/format'
import type { FireflyCatalog, NamedRef } from '#services/firefly_catalog'
import { ProposalInvalidError } from '#features/proposals/types'

/*
 * Contrôles communs aux propositions (A1, A3 à A7) : noms dans les listes
 * Firefly, bornes de nom et de montant. Chaque refus lève
 * `ProposalInvalidError` avec un message clair (l'IA peut reformuler).
 */

export const NAME_MAX = 100
export const AMOUNT_LIMITS = { min: 0.01, max: 100_000 } as const
/** Liste des noms existants recopiée dans un message d'erreur. */
const NAMES_MAX_CHARS = 600

type Input = Record<string, unknown>

/** Entrée brute de l'IA : un objet, sinon proposition invalide. */
export function asObject(raw: unknown): Input {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProposalInvalidError('proposals.invalid.input')
  }
  return raw as Input
}

/** Chaîne facultative, espaces retirés ; vide → `undefined`. */
export function optionalText(input: Input, key: string): string | undefined {
  const value = input[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new ProposalInvalidError('proposals.invalid.field', { key })
  return value.trim() || undefined
}

/** Nom de 1 à 100 caractères (budget, catégorie, tirelire…). */
export function checkName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  if (!name || name.length > NAME_MAX) {
    throw new ProposalInvalidError('proposals.invalid.name', { max: NAME_MAX })
  }
  return name
}

/** Montant arrondi au centime, entre 0,01 et 100 000. */
export function checkLimitAmount(value: unknown): number {
  const amount = typeof value === 'number' ? value : Number.NaN
  const rounded = Math.round(amount * 100) / 100
  if (!Number.isFinite(rounded) || rounded < AMOUNT_LIMITS.min || rounded > AMOUNT_LIMITS.max) {
    throw new ProposalInvalidError('proposals.invalid.amount', {
      min: AMOUNT_LIMITS.min,
      max: AMOUNT_LIMITS.max,
    })
  }
  return rounded
}

function namesOf(refs: NamedRef[]): string {
  return clip(refs.map((r) => r.name).join(', '), NAMES_MAX_CHARS) || '—'
}

/** Budget actif par nom (casse ignorée) ; inconnu → refus avec la liste. */
export async function knownBudget(catalog: FireflyCatalog, name: string): Promise<NamedRef> {
  const budget = await catalog.budgetByName(name)
  if (budget) return budget
  throw new ProposalInvalidError('proposals.invalid.unknownBudget', {
    name,
    names: namesOf(await catalog.activeBudgets()),
  })
}

/** Catégorie Firefly par nom (casse ignorée) ; inconnue → refus avec la liste. */
export async function knownCategory(catalog: FireflyCatalog, name: string): Promise<NamedRef> {
  const category = await catalog.categoryByName(name)
  if (category) return category
  throw new ProposalInvalidError('proposals.invalid.unknownCategory', {
    name,
    names: namesOf(await catalog.categories()),
  })
}

/** Budget toujours existant avant exécution. */
export async function stillBudget(catalog: FireflyCatalog, ref: NamedRef | null): Promise<void> {
  if (ref && !(await catalog.budget(ref.id))) {
    throw new ProposalInvalidError('alerts.errors.budgetGone')
  }
}

/** Catégorie toujours existante avant exécution. */
export async function stillCategory(catalog: FireflyCatalog, ref: NamedRef | null): Promise<void> {
  if (ref && !(await catalog.category(ref.id))) {
    throw new ProposalInvalidError('alerts.errors.categoryGone')
  }
}

export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
