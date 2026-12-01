import { inject } from '@adonisjs/core'
import logger from '@adonisjs/core/services/logger'
import { CategoryRepository } from '#services/category_repository'
import { FireflyClient } from '#services/firefly_client'
import { SettingsService } from '#services/settings_service'
import { MANAGED_RULE_PREFIX, type CategoryDefinition } from '#lib/categories'
import { defaultCategories } from '#settings/default_categories'
import type { Rule } from '#types/firefly'

export type BootstrapSource = 'existing' | 'legacy' | 'firefly' | 'defaults'

/**
 * Reconstruit des catégories à partir des règles gérées par le bot dans
 * Firefly (« Catégorie · … ») : nom (action set_category), commerçants,
 * sources, abonnements et budget du repli. Fonction pure.
 */
export function categoriesFromRules(rules: Rule[]): CategoryDefinition[] {
  const byName = new Map<string, CategoryDefinition>()
  for (const rule of rules) {
    if (!rule.title.startsWith(MANAGED_RULE_PREFIX)) continue
    const name = rule.actions.find((a) => a.type === 'set_category')?.value
    if (!name) continue
    const category = byName.get(name) ?? {
      name,
      kind: 'expense' as const,
      merchants: [],
      sources: [],
      bills: [],
    }
    for (const t of rule.triggers) {
      if (t.type === 'destination_account_is') category.merchants!.push(t.value)
      if (t.type === 'source_account_is') category.sources!.push(t.value)
      if (t.type === 'bill_is') category.bills!.push(t.value)
      if (t.type === 'budget_is') {
        category.budget = t.value
        category.fallback = true
      }
    }
    byName.set(name, category)
  }
  // Une catégorie qui n'est reconnue que par ses sources est une catégorie de revenus.
  for (const category of byName.values()) {
    if (category.sources!.length && !category.merchants!.length && !category.bills!.length)
      category.kind = 'income'
  }
  return [...byName.values()]
}

/**
 * Premier démarrage avec les catégories en base : reprise, dans l'ordre,
 * de l'ancien fichier config/categories.ts s'il existe encore, sinon des
 * règles déjà créées dans Firefly, sinon d'une liste générique.
 */
@inject()
export class CategoryBootstrap {
  constructor(
    private readonly repository: CategoryRepository,
    private readonly firefly: FireflyClient,
    private readonly settings: SettingsService
  ) {}

  async run(): Promise<BootstrapSource> {
    if (!(await this.repository.isEmpty())) return 'existing'

    const legacy = await this.legacyFile()
    if (legacy.length) {
      await this.repository.replaceAll(legacy)
      return this.done('legacy', legacy.length)
    }

    const fromFirefly = await this.fromFirefly()
    if (fromFirefly.length) {
      await this.repository.replaceAll(fromFirefly)
      return this.done('firefly', fromFirefly.length)
    }

    const defaults = defaultCategories(await this.settings.get('locale'))
    await this.repository.replaceAll(defaults)
    return this.done('defaults', defaults.length)
  }

  /**
   * Ancien fichier de configuration (versions précédentes du bot).
   * À retirer une fois toutes les instances migrées.
   */
  private async legacyFile(): Promise<CategoryDefinition[]> {
    try {
      const module = await import('#config/categories')
      return module.default.categories
    } catch {
      return []
    }
  }

  private async fromFirefly(): Promise<CategoryDefinition[]> {
    try {
      const title = (await this.settings.get('ruleGroups')).categories
      const group = (await this.firefly.listRuleGroups()).find((g) => g.attributes.title === title)
      if (!group) return []
      const rules = await this.firefly.listRulesInGroup(group.id)
      return categoriesFromRules(rules.map((r) => r.attributes))
    } catch (error) {
      logger.warn({ err: error }, 'reprise des catégories depuis Firefly impossible')
      return []
    }
  }

  private done(source: BootstrapSource, count: number): BootstrapSource {
    logger.info({ source, count }, 'catégories initialisées en base')
    return source
  }
}
