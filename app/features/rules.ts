import { inject } from '@adonisjs/core'
import { SettingsService } from '#services/settings_service'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { CARD_PAYMENT_PREFIX, rawPrefix } from '#lib/merchant'
import { clip } from '#lib/format'
import type { Period } from '#lib/period'
import type { Rule } from '#types/firefly'

const TITLE_MAX = 100
/** Longueur max du mot-clé dans un customId (`trulem:` + 90 ≤ 100). */
const KEYWORD_ID_MAX = 90

/**
 * Mot-clé coupé pour tenir dans un `customId` Discord (100 caractères max).
 */
export function keywordForId(keyword: string): string {
  return keyword.slice(0, KEYWORD_ID_MAX)
}

/**
 * Groupe de règles Firefly introuvable (renommé ou supprimé).
 */
export class MissingRuleGroupError extends Error {
  constructor(readonly title: string) {
    super(`Groupe de règles « ${title} » introuvable dans Firefly`)
    this.name = 'MissingRuleGroupError'
  }
}

export interface RuleRequest {
  /** Nom propre du commerçant (`Carrefour City`). */
  cleanName: string
  /** Mot-clé brut cherché dans le libellé (`CARREFOUR CITY`). */
  keyword: string
  /** Nom du budget à affecter ; absent = pas de règle de budget. */
  budgetName?: string
  /** Nom de la catégorie à poser par la règle de renommage ; absent = aucune. */
  categoryName?: string
  /**
   * Libellé brut d'origine, pour choisir le déclencheur `description_starts`.
   * Absent : paiement carte (cas du tri hebdomadaire).
   */
  rawDescription?: string
  /** Débuts des libellés bruts de la banque (réglage `bankRawPrefixes`). */
  rawPrefixes?: readonly string[]
  /** Période sur laquelle appliquer les règles juste après leur création. */
  applyOn: Period
}

export interface CreatedRules {
  labelsRuleId: string
  budgetsRuleId: string | null
  /** Faux si la règle existait déjà (double soumission). */
  labelsCreated: boolean
  budgetsCreated: boolean
}

/**
 * Création de règles Firefly depuis Discord, au format des règles existantes
 * (`firefly-notify.py suggest`) : une règle de renommage dans « Libellés »,
 * une règle de budget dans « Budgets », puis application immédiate.
 */
@inject()
export class RuleCreator {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog,
    private readonly settings: SettingsService
  ) {}

  async create(request: RuleRequest): Promise<CreatedRules> {
    const { ruleGroups, bankRawPrefixes } = await this.settings.all()
    const labelsGroupId = await this.groupId(ruleGroups.labels)
    const labels = await this.ensureRule(
      labelsGroupId,
      labelsRule(labelsGroupId, { rawPrefixes: bankRawPrefixes, ...request })
    )

    let budgets: { id: string; created: boolean } | null = null
    if (request.budgetName) {
      const budgetsGroupId = await this.groupId(ruleGroups.budgets)
      budgets = await this.ensureRule(
        budgetsGroupId,
        budgetRule(budgetsGroupId, request.cleanName, request.budgetName)
      )
    }

    // Ordre important : le renommage d'abord, la règle de budget porte sur le nom propre.
    await this.firefly.triggerRule(labels.id, request.applyOn)
    if (budgets) await this.firefly.triggerRule(budgets.id, request.applyOn)

    return {
      labelsRuleId: labels.id,
      budgetsRuleId: budgets?.id ?? null,
      labelsCreated: labels.created,
      budgetsCreated: budgets?.created ?? false,
    }
  }

  private async groupId(title: string): Promise<string> {
    const id = await this.catalog.ruleGroupId(title)
    if (!id) throw new MissingRuleGroupError(title)
    return id
  }

  /**
   * Crée la règle sauf si une règle de même titre existe déjà dans le groupe.
   */
  private async ensureRule(groupId: string, rule: Rule): Promise<{ id: string; created: boolean }> {
    const existing = (await this.firefly.listRulesInGroup(groupId)).find(
      (r) => r.attributes.title === rule.title
    )
    if (existing) return { id: existing.id, created: false }
    const created = await this.firefly.createRule(rule)
    return { id: created.id, created: true }
  }
}

/**
 * Règle de renommage (groupe Libellés).
 */
export function labelsRule(groupId: string, request: RuleRequest): Rule {
  const prefix = request.rawDescription
    ? rawPrefix(request.rawDescription, request.rawPrefixes)
    : CARD_PAYMENT_PREFIX
  const triggers = [
    ...(prefix ? [trigger('description_starts', prefix)] : []),
    trigger('description_contains', request.keyword),
  ]
  return {
    title: clip(`${request.cleanName} (paiement ${request.keyword})`, TITLE_MAX),
    rule_group_id: groupId,
    trigger: 'store-journal',
    active: true,
    strict: true,
    stop_processing: true,
    triggers,
    actions: [
      action('set_destination_account', request.cleanName),
      action('set_description', request.cleanName),
      ...(request.categoryName ? [action('set_category', request.categoryName)] : []),
    ],
  }
}

/**
 * Règle de budget (groupe Budgets) : `set_budget` attend le nom du budget.
 */
export function budgetRule(groupId: string, cleanName: string, budgetName: string): Rule {
  return {
    title: clip(`${cleanName} → ${budgetName}`, TITLE_MAX),
    rule_group_id: groupId,
    trigger: 'store-journal',
    active: true,
    strict: true,
    stop_processing: true,
    triggers: [trigger('description_is', cleanName)],
    actions: [action('set_budget', budgetName)],
  }
}

function trigger(type: string, value: string) {
  return { type, value, active: true, stop_processing: false, prohibited: false }
}

function action(type: string, value: string) {
  return { type, value, active: true, stop_processing: false }
}
