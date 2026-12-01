import { inject } from '@adonisjs/core'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { CategoryError, CategoryRepository } from '#services/category_repository'
import { MANAGED_RULE_PREFIX, desiredRules, sameRule, type CategoriesConfig } from '#lib/categories'
import type { Resource, Rule } from '#types/firefly'

export interface SyncPlan {
  createCategories: string[]
  createGroup: boolean
  createRules: string[]
  updateRules: string[]
  deleteRules: string[]
  unchangedRules: number
}

export interface SyncOptions {
  dryRun?: boolean
  /** Reclasse l'historique sur cette période après la synchro. */
  history?: { start: string; end: string }
}

/**
 * Aligne Firefly sur les catégories en base : catégories manquantes créées,
 * groupe de règles « Catégories » créé (en dernier, après Libellés, Budgets
 * et Abonnements), règles gérées (titre « Catégorie · … ») créées, mises à
 * jour ou supprimées. Les catégories ne sont jamais supprimées, ni les règles
 * écrites à la main dans le groupe.
 */
@inject()
export default class CategorySync {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog,
    private readonly repository: CategoryRepository
  ) {}

  async run(options: SyncOptions = {}, override?: CategoriesConfig): Promise<SyncPlan> {
    const config = override ?? (await this.repository.load())
    const existingCategories = new Set(
      (await this.firefly.listCategories()).map((c) => c.attributes.name.toLowerCase())
    )
    const groups = await this.firefly.listRuleGroups()
    const group = groups.find((g) => g.attributes.title === config.ruleGroup) ?? null
    const currentRules = group ? await this.firefly.listRulesInGroup(group.id) : []
    const managed = currentRules.filter((r) => r.attributes.title.startsWith(MANAGED_RULE_PREFIX))
    const desired = desiredRules(config)

    // Garde-fou : une configuration vide supprimerait toutes les règles gérées
    // (ex. base pas encore initialisée).
    if (config.categories.length === 0 && managed.length > 0) throw new CategoryError('emptySync')

    // Règles gérées restées dans un ancien groupe (après /config groups categories) :
    // elles seraient en double avec celles du nouveau groupe.
    const strays: { id: string; title: string; group: string }[] = []
    for (const other of groups.filter((g) => g.id !== group?.id)) {
      for (const rule of await this.firefly.listRulesInGroup(other.id)) {
        if (rule.attributes.title.startsWith(MANAGED_RULE_PREFIX))
          strays.push({ id: rule.id, title: rule.attributes.title, group: other.attributes.title })
      }
    }

    const plan = computePlan(config, existingCategories, group !== null, managed, desired)
    plan.deleteRules.push(...strays.map((r) => `${r.title} (${r.group})`))
    if (options.dryRun) return plan
    for (const rule of strays) await this.firefly.deleteRule(rule.id)

    for (const name of plan.createCategories) await this.firefly.createCategory(name)

    const groupId =
      group?.id ??
      (
        await this.firefly.createRuleGroup(
          config.ruleGroup,
          Math.max(0, ...groups.map((g) => g.attributes.order ?? 0)) + 1
        )
      ).id

    const byTitle = new Map(managed.map((r) => [r.attributes.title, r]))
    for (const rule of desired) {
      const current = byTitle.get(rule.title)
      if (!current) {
        await this.firefly.createRule({ ...rule, rule_group_id: groupId })
      } else if (!sameRule(current.attributes, rule) || current.attributes.order !== rule.order) {
        await this.firefly.updateRule(current.id, { ...rule, rule_group_id: groupId })
      }
    }
    const wanted = new Set(desired.map((r) => r.title))
    for (const rule of managed) {
      if (!wanted.has(rule.attributes.title)) await this.firefly.deleteRule(rule.id)
    }

    await this.catalog.invalidate()
    if (options.history) await this.firefly.triggerRuleGroup(groupId, options.history)
    return plan
  }
}

/**
 * Différence entre l'état de Firefly et la configuration (fonction pure).
 */
export function computePlan(
  config: CategoriesConfig,
  existingCategories: Set<string>,
  groupExists: boolean,
  managed: Resource<Rule & { order?: number }>[],
  desired: ReturnType<typeof desiredRules>
): SyncPlan {
  const byTitle = new Map(managed.map((r) => [r.attributes.title, r]))
  const wanted = new Set(desired.map((r) => r.title))
  const plan: SyncPlan = {
    createCategories: config.categories
      .map((c) => c.name)
      .filter((name) => !existingCategories.has(name.toLowerCase())),
    createGroup: !groupExists,
    createRules: [],
    updateRules: [],
    deleteRules: managed.map((r) => r.attributes.title).filter((title) => !wanted.has(title)),
    unchangedRules: 0,
  }
  for (const rule of desired) {
    const current = byTitle.get(rule.title)
    if (!current) plan.createRules.push(rule.title)
    else if (!sameRule(current.attributes, rule) || current.attributes.order !== rule.order)
      plan.updateRules.push(rule.title)
    else plan.unchangedRules++
  }
  return plan
}
