import app from '@adonisjs/core/services/app'
import { errors as vineErrors } from '@vinejs/vine'
import {
  RuleCreator,
  MissingRuleGroupError,
  keywordForId,
  type CreatedRules,
} from '#features/rules'
import TransactionAlerts from '#features/transaction_alerts'
import AlertMessage from '#models/alert_message'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { ruleModalValidator, normalizeModalFields } from '#validators/rule_modal'
import { extractMerchant, suggestMerchantName } from '#lib/merchant'
import { addDays, lastDays } from '#lib/period'
import { clip } from '#lib/format'
import { CategoryRepository } from '#services/category_repository'
import { orderExpenseCategories } from '#lib/categories'
import { customId, type ComponentContext, type ComponentHandler } from '#discord/types'
import { Colors, type InteractionResult, type Modal } from '#types/messages'

/** Fenêtre d'application des règles créées depuis le tri. */
const TRIAGE_WINDOW_DAYS = 120
const FIELD = { name: 'name', budget: 'budget', category: 'category', keyword: 'keyword' } as const

/**
 * Modal « Créer une règle », commun à l'alerte F1 et au tri F4.
 */
export async function ruleModal(
  id: string,
  defaults: { keyword: string; budget?: string | null }
): Promise<Modal> {
  const catalog = await app.container.make(FireflyCatalog)
  // Pas d'appel réseau ici (modal à ouvrir en moins de 3 s) : cache seulement,
  // et on le réchauffe en arrière-plan pour la validation du formulaire.
  const cached = await catalog.cachedBudgets()
  if (!cached) void catalog.activeBudgets().catch(() => {})
  // Catégories validées à la soumission : on réchauffe leur cache dès maintenant.
  void catalog.categories().catch(() => {})
  const budgets = (cached ?? []).map((b) => b.name).join(', ')
  return {
    customId: id,
    title: 'Créer une règle',
    inputs: [
      {
        customId: FIELD.name,
        label: 'Nom propre du commerçant',
        value: clip(suggestMerchantName(defaults.keyword), 60),
        maxLength: 60,
      },
      {
        customId: FIELD.budget,
        label: 'Budget (vide = aucun)',
        value: defaults.budget ?? undefined,
        placeholder: clip(budgets || 'Nom d’un budget Firefly', 100),
        required: false,
        maxLength: 100,
      },
      {
        customId: FIELD.category,
        label: 'Catégorie (vide = aucune)',
        placeholder: 'Ex. Alimentation, Carburant, Streaming…',
        required: false,
        maxLength: 100,
      },
      {
        customId: FIELD.keyword,
        label: 'Mot-clé du libellé brut',
        value: clip(defaults.keyword, 90),
        maxLength: 90,
      },
    ],
  }
}

function ephemeral(description: string, color: number = Colors.danger): InteractionResult {
  return { type: 'reply', ephemeral: true, message: { embeds: [{ description, color }] } }
}

type ParsedFields = {
  name: string
  budget: string | null
  category: string | null
  keyword: string
}

/**
 * Valide le modal et résout le budget ; renvoie une réponse d'erreur sinon.
 */
async function parseFields(ctx: ComponentContext): Promise<ParsedFields | InteractionResult> {
  let data: { name: string; budget?: string; category?: string; keyword: string }
  try {
    data = await ruleModalValidator.validate(normalizeModalFields(ctx.fields))
  } catch (error) {
    if (error instanceof vineErrors.E_VALIDATION_ERROR) {
      const messages = (error.messages as { message: string }[]).map((m) => `• ${m.message}`)
      return ephemeral(`⚠️ Formulaire invalide :\n${messages.join('\n')}`, Colors.warning)
    }
    throw error
  }

  const catalog = await app.container.make(FireflyCatalog)

  let budgetName: string | null = null
  if (data.budget) {
    const budget = await catalog.budgetByName(data.budget)
    if (!budget) {
      const names = (await catalog.activeBudgets()).map((b) => b.name).join(', ')
      return ephemeral(
        `⚠️ Budget « ${data.budget} » inconnu. Budgets actifs : ${names}`,
        Colors.warning
      )
    }
    budgetName = budget.name
  }

  let categoryName: string | null = null
  if (data.category) {
    const category = await catalog.categoryByName(data.category)
    if (!category) {
      const repository = await app.container.make(CategoryRepository)
      const names = orderExpenseCategories(await catalog.categories(), await repository.load())
        .map((c) => c.name)
        .join(', ')
      return ephemeral(
        clip(`⚠️ Catégorie « ${data.category} » inconnue. Catégories : ${names}`, 1900),
        Colors.warning
      )
    }
    categoryName = category.name
  }

  return { name: data.name, budget: budgetName, category: categoryName, keyword: data.keyword }
}

function resolutionText(fields: ParsedFields): string {
  const budget = fields.budget ? ` · Budget : ${fields.budget}` : ''
  const category = fields.category ? ` · Catégorie : ${fields.category}` : ''
  return `Règle « ${fields.name} »${budget}${category}`
}

function summary(fields: ParsedFields, rules: CreatedRules): string {
  const state = (created: boolean) => (created ? 'créée' : 'déjà existante')
  const category = fields.category ? ` (catégorie ${fields.category})` : ''
  const lines = [
    `✅ Règle de renommage « ${fields.name} »${category} ${state(rules.labelsCreated)} et appliquée.`,
  ]
  if (fields.budget) {
    lines.push(
      `✅ Règle de budget « ${fields.budget} » ${state(rules.budgetsCreated)} et appliquée.`
    )
  }
  return lines.join('\n')
}

/**
 * Crée les règles ; traduit les erreurs métier en réponse éphémère.
 */
async function createRules(
  fields: ParsedFields,
  rawDescription: string | undefined,
  applyOn: { start: string; end: string }
): Promise<CreatedRules | InteractionResult> {
  const creator = await app.container.make(RuleCreator)
  try {
    return await creator.create({
      cleanName: fields.name,
      keyword: fields.keyword,
      budgetName: fields.budget ?? undefined,
      categoryName: fields.category ?? undefined,
      rawDescription,
      applyOn,
    })
  } catch (error) {
    if (error instanceof MissingRuleGroupError)
      return ephemeral(`⚠️ ${error.message}`, Colors.warning)
    throw error
  }
}

function isResult(value: unknown): value is InteractionResult {
  return typeof value === 'object' && value !== null && 'type' in value
}

export const handlers: ComponentHandler[] = [
  /**
   * F1 : bouton « Créer une règle » d'une alerte → modal pré-rempli.
   */
  {
    prefix: 'rule',
    kind: 'button',
    defer: 'none',
    async handle(ctx) {
      const journalId = ctx.args[0]
      // Libellé enregistré avec l'alerte : pas d'appel à Firefly avant le modal.
      const alert = await AlertMessage.findBy('journal_id', journalId)
      let description = alert?.description ?? null
      let budget = alert?.budgetName ?? null
      if (description === null) {
        // Alerte antérieure à cet enregistrement : relecture sans retry.
        const firefly = await app.container.make(FireflyClient)
        const transaction = await firefly.getJournal(journalId, { retry: false, timeoutMs: 2000 })
        if (!transaction) return ephemeral('Transaction introuvable dans Firefly (supprimée ?).')
        description = transaction.description
        budget = transaction.budget_name
      }
      return {
        type: 'modal',
        modal: await ruleModal(customId('rulem', journalId), {
          keyword: extractMerchant(description),
          budget,
        }),
      }
    },
  },

  /**
   * F1 : validation du modal → règles créées, alerte marquée traitée.
   */
  {
    prefix: 'rulem',
    kind: 'modal',
    defer: 'update',
    async handle(ctx) {
      const journalId = ctx.args[0]
      const fields = await parseFields(ctx)
      if (isResult(fields)) return fields

      const firefly = await app.container.make(FireflyClient)
      const transaction = await firefly.getJournal(journalId)
      if (!transaction) return ephemeral('Transaction introuvable dans Firefly (supprimée ?).')

      const day = transaction.date.slice(0, 10)
      const rules = await createRules(fields, transaction.description, {
        start: addDays(day, -1),
        end: addDays(day, 1),
      })
      if (isResult(rules)) return rules

      const resolution = resolutionText(fields)
      const claimed = await AlertMessage.claim(journalId, 'handled', ctx.user.id, resolution)
      if (!claimed) {
        return ephemeral(
          `${summary(fields, rules)}\nL’alerte avait déjà été traitée.`,
          Colors.success
        )
      }
      const alerts = await app.container.make(TransactionAlerts)
      return {
        type: 'update',
        message: await alerts.resolvedMessage(journalId, resolution, ctx.user.mention),
      }
    },
  },

  /**
   * F4 : bouton « Créer la règle » du tri hebdomadaire → modal.
   */
  {
    prefix: 'trule',
    kind: 'button',
    defer: 'none',
    async handle(ctx) {
      const keyword = ctx.args.join(':')
      return {
        type: 'modal',
        modal: await ruleModal(customId('trulem', keywordForId(keyword)), { keyword }),
      }
    },
  },

  /**
   * F4 : validation → règles créées et appliquées sur 120 jours.
   */
  {
    prefix: 'trulem',
    kind: 'modal',
    defer: 'reply',
    async handle(ctx) {
      const fields = await parseFields(ctx)
      if (isResult(fields)) return fields
      const rules = await createRules(fields, undefined, lastDays(TRIAGE_WINDOW_DAYS))
      if (isResult(rules)) return rules
      return ephemeral(
        `${summary(fields, rules)}\nAppliquées aux ${TRIAGE_WINDOW_DAYS} derniers jours.`,
        Colors.success
      )
    },
  },
]
