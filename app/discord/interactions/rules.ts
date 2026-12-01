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
import { translator, type Translator } from '#lib/i18n'

/** Fenêtre d'application des règles créées depuis le tri. */
const TRIAGE_WINDOW_DAYS = 120
const FIELD = { name: 'name', budget: 'budget', category: 'category', keyword: 'keyword' } as const

/**
 * Modal « Créer une règle », commun à l'alerte F1 et au tri F4.
 */
export async function ruleModal(
  id: string,
  defaults: {
    keyword: string
    budget?: string | null
    /** Nom propre proposé (défaut : déduit du mot-clé). */
    name?: string
    category?: string | null
  },
  tr: Translator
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
    title: tr.t('rules.modal.title'),
    inputs: [
      {
        customId: FIELD.name,
        label: tr.t('rules.modal.name'),
        value: clip(defaults.name || suggestMerchantName(defaults.keyword), 60),
        maxLength: 60,
      },
      {
        customId: FIELD.budget,
        label: tr.t('rules.modal.budget'),
        value: defaults.budget ?? undefined,
        placeholder: clip(budgets || tr.t('rules.modal.budgetPlaceholder'), 100),
        required: false,
        maxLength: 100,
      },
      {
        customId: FIELD.category,
        label: tr.t('rules.modal.category'),
        value: defaults.category ?? undefined,
        placeholder: tr.t('rules.modal.categoryPlaceholder'),
        required: false,
        maxLength: 100,
      },
      {
        customId: FIELD.keyword,
        label: tr.t('rules.modal.keyword'),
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
async function parseFields(
  ctx: ComponentContext,
  tr: Translator
): Promise<ParsedFields | InteractionResult> {
  let data: { name: string; budget?: string; category?: string; keyword: string }
  try {
    data = await ruleModalValidator.validate(normalizeModalFields(ctx.fields), {
      messagesProvider: tr.i18n.createMessagesProvider('rules.validation'),
    })
  } catch (error) {
    if (error instanceof vineErrors.E_VALIDATION_ERROR) {
      const messages = (error.messages as { message: string }[]).map((m) => `• ${m.message}`)
      return ephemeral(
        tr.t('rules.errors.invalidForm', { errors: messages.join('\n') }),
        Colors.warning
      )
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
        tr.t('rules.errors.unknownBudget', { budget: data.budget, names }),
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
        clip(tr.t('rules.errors.unknownCategory', { category: data.category, names }), 1900),
        Colors.warning
      )
    }
    categoryName = category.name
  }

  return { name: data.name, budget: budgetName, category: categoryName, keyword: data.keyword }
}

function resolutionText(fields: ParsedFields, tr: Translator): string {
  const budget = fields.budget ? tr.t('rules.resolution.budget', { budget: fields.budget }) : ''
  const category = fields.category
    ? tr.t('rules.resolution.category', { category: fields.category })
    : ''
  return tr.t('rules.resolution.rule', { name: fields.name, budget, category })
}

function summary(fields: ParsedFields, rules: CreatedRules, tr: Translator): string {
  const state = (created: boolean) =>
    tr.t(created ? 'rules.summary.created' : 'rules.summary.existing')
  const category = fields.category
    ? tr.t('rules.summary.category', { category: fields.category })
    : ''
  const lines = [
    tr.t('rules.summary.labels', {
      name: fields.name,
      category,
      state: state(rules.labelsCreated),
    }),
  ]
  if (fields.budget) {
    lines.push(
      tr.t('rules.summary.budget', { budget: fields.budget, state: state(rules.budgetsCreated) })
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
  applyOn: { start: string; end: string },
  tr: Translator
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
      return ephemeral(tr.t('rules.errors.missingGroup', { title: error.title }), Colors.warning)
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
      const tr = await translator()
      // Libellé enregistré avec l'alerte : pas d'appel à Firefly avant le modal.
      const alert = await AlertMessage.findBy('journal_id', journalId)
      let description = alert?.description ?? null
      let budget = alert?.budgetName ?? null
      if (description === null) {
        // Alerte antérieure à cet enregistrement : relecture sans retry.
        const firefly = await app.container.make(FireflyClient)
        const transaction = await firefly.getJournal(journalId, { retry: false, timeoutMs: 2000 })
        if (!transaction) return ephemeral(tr.t('alerts.errors.transactionGone'))
        description = transaction.description
        budget = transaction.budget_name
      }
      return {
        type: 'modal',
        modal: await ruleModal(
          customId('rulem', journalId),
          { keyword: extractMerchant(description), budget },
          tr
        ),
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
      const tr = await translator()
      const fields = await parseFields(ctx, tr)
      if (isResult(fields)) return fields

      const firefly = await app.container.make(FireflyClient)
      const transaction = await firefly.getJournal(journalId)
      if (!transaction) return ephemeral(tr.t('alerts.errors.transactionGone'))

      const day = transaction.date.slice(0, 10)
      const rules = await createRules(
        fields,
        transaction.description,
        { start: addDays(day, -1), end: addDays(day, 1) },
        tr
      )
      if (isResult(rules)) return rules

      const resolution = resolutionText(fields, tr)
      const claimed = await AlertMessage.claim(journalId, 'handled', ctx.user.id, resolution)
      if (!claimed) {
        return ephemeral(
          `${summary(fields, rules, tr)}\n${tr.t('rules.summary.alreadyHandled')}`,
          Colors.success
        )
      }
      const alerts = await app.container.make(TransactionAlerts)
      const alert = await AlertMessage.findBy('journal_id', journalId)
      if (alert && ctx.message && ctx.message.messageId !== alert.messageId) {
        // Modal ouvert depuis une suggestion IA (réponse éphémère) : on édite
        // l'alerte d'origine et on remplace la suggestion par le résumé.
        await alerts.refreshAlert(alert, resolution, ctx.user.mention)
        return {
          type: 'update',
          message: {
            embeds: [{ description: summary(fields, rules, tr), color: Colors.success }],
            components: [],
          },
        }
      }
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
        modal: await ruleModal(
          customId('trulem', keywordForId(keyword)),
          { keyword },
          await translator()
        ),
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
      const tr = await translator()
      const fields = await parseFields(ctx, tr)
      if (isResult(fields)) return fields
      const rules = await createRules(fields, undefined, lastDays(TRIAGE_WINDOW_DAYS), tr)
      if (isResult(rules)) return rules
      return ephemeral(
        `${summary(fields, rules, tr)}\n${tr.t('rules.summary.appliedDays', { days: TRIAGE_WINDOW_DAYS })}`,
        Colors.success
      )
    },
  },
]
