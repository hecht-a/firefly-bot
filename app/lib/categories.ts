import type { Rule, RuleTrigger } from '#types/firefly'

/**
 * Définition d'une catégorie (voir config/categories.ts).
 */
export interface CategoryDefinition {
  name: string
  kind?: 'expense' | 'income'
  budget?: string
  merchants?: string[]
  sources?: string[]
  bills?: string[]
  fallback?: boolean
}

export interface CategoriesConfig {
  ruleGroup: string
  categories: CategoryDefinition[]
}

/** Préfixe des règles gérées par le bot : seules celles-ci sont modifiées ou supprimées. */
export const MANAGED_RULE_PREFIX = 'Catégorie · '

/**
 * Valide la configuration au chargement : noms uniques, commerçant ou source
 * rattaché à une seule catégorie, au plus un repli par budget.
 */
export function defineCategories(config: CategoriesConfig): CategoriesConfig {
  const errors: string[] = []
  const seen = new Map<string, string>()
  const fallbacks = new Map<string, string>()
  const names = new Set<string>()

  for (const category of config.categories) {
    if (names.has(category.name)) errors.push(`catégorie en double : ${category.name}`)
    names.add(category.name)
    for (const [kind, values] of [
      ['commerçant', category.merchants],
      ['source', category.sources],
      ['abonnement', category.bills],
    ] as const) {
      for (const value of values ?? []) {
        const key = `${kind}:${value.toLowerCase()}`
        const owner = seen.get(key)
        if (owner) errors.push(`${kind} « ${value} » dans « ${owner} » et « ${category.name} »`)
        seen.set(key, category.name)
      }
    }
    if (category.fallback) {
      if (!category.budget) errors.push(`repli sans budget : ${category.name}`)
      const owner = category.budget ? fallbacks.get(category.budget) : undefined
      if (owner) errors.push(`deux replis pour le budget « ${category.budget} »`)
      if (category.budget) fallbacks.set(category.budget, category.name)
    }
  }
  if (errors.length) throw new Error(`config/categories.ts invalide :\n- ${errors.join('\n- ')}`)
  return config
}

function trigger(type: string, value: string): RuleTrigger {
  return { type, value, active: true, stop_processing: false, prohibited: false }
}

/** Règle désirée (sans groupe) : titre unique, ordre d'exécution dans le groupe. */
export interface DesiredRule extends Omit<Rule, 'rule_group_id'> {
  order: number
}

/**
 * Règles Firefly à créer pour la configuration, dans l'ordre d'exécution :
 * d'abord les correspondances précises (commerçants, sources, abonnements),
 * puis les replis par budget, qui ne touchent qu'aux opérations sans catégorie.
 */
export function desiredRules(config: CategoriesConfig): DesiredRule[] {
  const precise: Omit<DesiredRule, 'order'>[] = []
  const fallbacks: Omit<DesiredRule, 'order'>[] = []

  for (const category of config.categories) {
    const action = [
      { type: 'set_category', value: category.name, active: true, stop_processing: false },
    ]
    const groups: [string, string, string[] | undefined][] = [
      ['commerçants', 'destination_account_is', category.merchants],
      ['sources', 'source_account_is', category.sources],
      ['abonnements', 'bill_is', category.bills],
    ]
    for (const [label, type, values] of groups) {
      if (!values?.length) continue
      // Une seule règle « l'un ou l'autre » (strict: false) par catégorie et par type.
      precise.push({
        title: `${MANAGED_RULE_PREFIX}${category.name} · ${label}`,
        trigger: 'store-journal',
        active: true,
        strict: false,
        stop_processing: true,
        triggers: values.map((value) => trigger(type, value)),
        actions: action,
      })
    }
    if (category.fallback && category.budget) {
      fallbacks.push({
        title: `${MANAGED_RULE_PREFIX}${category.name} · repli ${category.budget}`,
        trigger: 'store-journal',
        active: true,
        strict: true,
        stop_processing: true,
        triggers: [trigger('budget_is', category.budget), trigger('has_no_category', 'true')],
        actions: action,
      })
    }
  }
  return [...precise, ...fallbacks].map((rule, index) => ({ ...rule, order: index + 1 }))
}

/**
 * Vrai si deux règles ont le même contenu (déclencheurs, actions, réglages).
 */
export function sameRule(a: Omit<Rule, 'rule_group_id'>, b: Omit<Rule, 'rule_group_id'>): boolean {
  const pick = (rule: Omit<Rule, 'rule_group_id'>) =>
    JSON.stringify({
      strict: rule.strict,
      stop: rule.stop_processing,
      active: rule.active,
      triggers: rule.triggers.map((t) => [t.type, t.value]),
      actions: rule.actions.map((action) => [action.type, action.value]),
    })
  return pick(a) === pick(b)
}

/**
 * Catégories ordonnées comme dans la configuration (donc groupées par budget),
 * celles inconnues de la configuration à la fin. Dépenses seulement.
 */
export function orderExpenseCategories<T extends { name: string }>(
  categories: T[],
  config: CategoriesConfig
): T[] {
  const rank = new Map(config.categories.map((c, i) => [c.name, i]))
  const income = new Set(config.categories.filter((c) => c.kind === 'income').map((c) => c.name))
  return categories
    .filter((c) => !income.has(c.name))
    .sort(
      (a, b) =>
        (rank.get(a.name) ?? 999) - (rank.get(b.name) ?? 999) || a.name.localeCompare(b.name)
    )
}

/**
 * Découpe une liste en paquets (listes déroulantes Discord : 25 options max).
 */
export function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size))
  return chunks
}

/**
 * Budget associé à une catégorie dans la configuration.
 */
export function budgetOfCategory(name: string, config: CategoriesConfig): string | null {
  return config.categories.find((c) => c.name === name)?.budget ?? null
}
