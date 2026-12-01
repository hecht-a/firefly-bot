import { DateTime } from 'luxon'
import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import { SettingsService } from '#services/settings_service'
import { defineCategories, type CategoriesConfig, type CategoryDefinition } from '#lib/categories'

export type MatcherType = 'merchant' | 'source' | 'bill'

const MATCHER_FIELD: Record<MatcherType, 'merchants' | 'sources' | 'bills'> = {
  merchant: 'merchants',
  source: 'sources',
  bill: 'bills',
}

/** Motifs de refus ; message traduit `categories.errors.<code>` (resources/lang). */
export type CategoryErrorCode =
  'exists' | 'noBudget' | 'notAttached' | 'notFound' | 'invalid' | 'emptySync'

/**
 * Erreur métier sur les catégories, affichée par `/categorie`.
 */
export class CategoryError extends Error {
  constructor(
    readonly code: CategoryErrorCode,
    readonly params: Record<string, string> = {}
  ) {
    super(`catégories : ${code} ${JSON.stringify(params)}`)
    this.name = 'CategoryError'
  }
}

interface DefinitionRow {
  id: number
  name: string
  kind: 'expense' | 'income'
  budget: string | null
  fallback: number | boolean
  position: number
}

interface MatcherRow {
  category_id: number
  type: MatcherType
  value: string
}

/**
 * Catégories en base (tables `category_definitions` / `category_matchers`).
 *
 * Toute écriture recharge la configuration complète, la modifie et la valide
 * avec `defineCategories` avant d'écrire : un commerçant ne peut appartenir
 * qu'à une catégorie, un budget n'a qu'une catégorie par défaut.
 */
@inject()
export class CategoryRepository {
  constructor(private readonly settings: SettingsService) {}

  async isEmpty(): Promise<boolean> {
    const row = await db.from('category_definitions').count('* as total').first()
    return Number(row?.total ?? 0) === 0
  }

  /**
   * Configuration complète, dans l'ordre d'affichage.
   */
  async load(): Promise<CategoriesConfig> {
    const ruleGroups = await this.settings.get('ruleGroups')
    // Lecture cohérente : jamais des catégories sans leurs correspondances
    // pendant un replaceAll d'un autre process.
    const [definitions, matchers] = await db.transaction(async (trx) => [
      (await trx.from('category_definitions').orderBy('position').orderBy('id')) as DefinitionRow[],
      (await trx.from('category_matchers').orderBy('id')) as MatcherRow[],
    ])
    return {
      ruleGroup: ruleGroups.categories,
      categories: definitions.map((d) => {
        const own = matchers.filter((m) => m.category_id === d.id)
        const values = (type: MatcherType) => own.filter((m) => m.type === type).map((m) => m.value)
        return {
          name: d.name,
          kind: d.kind,
          budget: d.budget ?? undefined,
          fallback: Boolean(d.fallback),
          merchants: values('merchant'),
          sources: values('source'),
          bills: values('bill'),
        }
      }),
    }
  }

  /**
   * Remplace toutes les catégories (import initial, `/categorie import`).
   */
  async replaceAll(categories: CategoryDefinition[]): Promise<void> {
    const ruleGroup = (await this.settings.get('ruleGroups')).categories
    defineCategories({ ruleGroup, categories })
    const now = DateTime.now().toSQL()
    await db.transaction(async (trx) => {
      await trx.from('category_matchers').delete()
      await trx.from('category_definitions').delete()
      for (const [position, category] of categories.entries()) {
        const [id] = await trx.table('category_definitions').insert({
          name: category.name,
          kind: category.kind ?? 'expense',
          budget: category.budget ?? null,
          fallback: Boolean(category.fallback),
          position,
          created_at: now,
          updated_at: now,
        })
        for (const type of Object.keys(MATCHER_FIELD) as MatcherType[]) {
          for (const value of category[MATCHER_FIELD[type]] ?? []) {
            await trx
              .table('category_matchers')
              .insert({ category_id: id, type, value, created_at: now })
          }
        }
      }
    })
  }

  /**
   * Applique une modification à la configuration, la valide et l'enregistre.
   */
  async update(change: (categories: CategoryDefinition[]) => void): Promise<CategoriesConfig> {
    const config = await this.load()
    const categories = structuredClone(config.categories)
    change(categories)
    try {
      defineCategories({ ruleGroup: config.ruleGroup, categories })
    } catch (error) {
      // Détail technique (incohérence de la configuration), non traduit.
      throw new CategoryError('invalid', {
        details: error instanceof Error ? error.message : String(error),
      })
    }
    await this.replaceAll(categories)
    return { ruleGroup: config.ruleGroup, categories }
  }

  /* ---------------------------------------------------------------- */
  /* Opérations unitaires (/categorie)                                  */
  /* ---------------------------------------------------------------- */

  async add(definition: CategoryDefinition): Promise<void> {
    await this.update((categories) => {
      if (find(categories, definition.name, false))
        throw new CategoryError('exists', { name: definition.name })
      categories.push({ merchants: [], sources: [], bills: [], ...definition })
    })
  }

  async remove(name: string): Promise<void> {
    await this.update((categories) => {
      const index = categories.indexOf(find(categories, name))
      categories.splice(index, 1)
    })
  }

  async setBudget(name: string, budget: string | null): Promise<void> {
    await this.update((categories) => {
      const category = find(categories, name)
      // Changement de budget : la catégorie n'est plus la catégorie par défaut
      // (le nouveau budget peut déjà en avoir une).
      if (category.budget !== (budget ?? undefined)) category.fallback = false
      category.budget = budget ?? undefined
    })
  }

  /** Catégorie par défaut de son budget (une seule par budget). */
  async setFallback(name: string, fallback: boolean): Promise<void> {
    await this.update((categories) => {
      const category = find(categories, name)
      if (fallback && !category.budget) throw new CategoryError('noBudget', { name: category.name })
      if (fallback) {
        for (const other of categories) if (other.budget === category.budget) other.fallback = false
      }
      category.fallback = fallback
    })
  }

  /**
   * Rattache un commerçant, une source ou un abonnement à une catégorie
   * (le retire de son éventuelle catégorie précédente).
   */
  async attach(name: string, type: MatcherType, value: string): Promise<string | null> {
    let previous: string | null = null
    await this.update((categories) => {
      const field = MATCHER_FIELD[type]
      const wanted = value.trim().toLowerCase()
      for (const other of categories) {
        const before = other[field]?.length ?? 0
        other[field] = (other[field] ?? []).filter((v) => v.toLowerCase() !== wanted)
        if ((other[field]?.length ?? 0) < before) previous = other.name
      }
      const category = find(categories, name)
      category[field] = [...(category[field] ?? []), value.trim()]
    })
    return previous
  }

  async detach(type: MatcherType, value: string): Promise<string | null> {
    let owner: string | null = null
    await this.update((categories) => {
      const field = MATCHER_FIELD[type]
      const wanted = value.trim().toLowerCase()
      for (const category of categories) {
        const before = category[field]?.length ?? 0
        category[field] = (category[field] ?? []).filter((v) => v.toLowerCase() !== wanted)
        if ((category[field]?.length ?? 0) < before) owner = category.name
      }
      if (!owner) throw new CategoryError('notAttached', { value })
    })
    return owner
  }
}

function find(categories: CategoryDefinition[], name: string): CategoryDefinition
function find(
  categories: CategoryDefinition[],
  name: string,
  required: false
): CategoryDefinition | undefined
function find(categories: CategoryDefinition[], name: string, required = true) {
  const wanted = name.trim().toLowerCase()
  const category = categories.find((c) => c.name.toLowerCase() === wanted)
  if (!category && required) throw new CategoryError('notFound', { name })
  return category
}
