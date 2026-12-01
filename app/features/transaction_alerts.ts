import { inject } from '@adonisjs/core'
import logger from '@adonisjs/core/services/logger'
import { SettingsService } from '#services/settings_service'
import { Notifier } from '#discord/notifier'
import type { InteractionUser } from '#discord/types'
import {
  deletedAlert,
  largeExpenseAlert,
  pendingAlert,
  resolvedAlert,
  type AlertChoices,
  type AlertReason,
} from '#embeds/transaction_alert'
import { CategoryRepository } from '#services/category_repository'
import { budgetOfCategory, orderExpenseCategories } from '#lib/categories'
import { isRawDescription } from '#lib/merchant'
import { lastDays } from '#lib/period'
import AlertMessage from '#models/alert_message'
import { insertIfAbsent } from '#models/budget_alert'
import SeenJournal, { type SeenOutcome } from '#models/seen_journal'
import { FireflyCatalog } from '#services/firefly_catalog'
import { FireflyClient } from '#services/firefly_client'
import type { Transaction } from '#types/firefly'
import { Colors, type InteractionResult, type Message } from '#types/messages'
import { translator, type Translator } from '#lib/i18n'
import { AiClient } from '#services/ai/ai_client'
import Anomalies from '#features/anomalies'

const DAY_MS = 24 * 60 * 60 * 1000

export type Classification =
  { kind: 'review'; reasons: AlertReason[] } | { kind: 'large' } | { kind: 'clean' }

/**
 * Classe un retrait : à trier (sans budget ou libellé brut), grosse dépense
 * propre (≥ seuil) ou rien à signaler. Les autres types ne sont jamais signalés.
 */
export function classify(
  transaction: Transaction,
  threshold: number,
  rawPrefixes?: readonly string[]
): Classification {
  if (transaction.type !== 'withdrawal') return { kind: 'clean' }
  const reasons: AlertReason[] = []
  if (!transaction.budget_id) reasons.push('no_budget')
  if (isRawDescription(transaction.description, rawPrefixes)) reasons.push('raw_label')
  if (reasons.length > 0) return { kind: 'review', reasons }
  const amount = Math.abs(Number.parseFloat(transaction.amount) || 0)
  return amount >= threshold ? { kind: 'large' } : { kind: 'clean' }
}

const OUTCOMES: Record<Classification['kind'], SeenOutcome> = {
  review: 'alerted',
  large: 'large',
  clean: 'clean',
}

/**
 * F1 — alertes nouvelles transactions.
 *
 * Idempotence : le journal est inscrit dans `seen_journals` (clé primaire)
 * avant tout envoi ; un webhook reçu deux fois ou un passage horaire qui
 * recroise le même journal ne produit donc qu'une alerte.
 */
@inject()
export default class TransactionAlerts {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly notifier: Notifier,
    private readonly catalog: FireflyCatalog,
    private readonly settings: SettingsService,
    private readonly categories: CategoryRepository,
    private readonly ai: AiClient,
    private readonly anomalies: Anomalies
  ) {}

  /**
   * Analyse un journal relu via l'API (état après passage des règles).
   */
  async analyzeJournal(journalId: string): Promise<void> {
    const transaction = await this.firefly.getJournal(journalId)
    if (!transaction) {
      logger.debug({ journalId }, 'journal introuvable, rien à analyser')
      return
    }
    await this.process(transaction)
  }

  /**
   * Repasse sur les `days` derniers jours ; renvoie le nombre d'alertes postées.
   */
  async runPass(days = 7): Promise<number> {
    const transactions = await this.firefly.listTransactions({
      type: 'withdrawal',
      ...lastDays(days),
    })
    if (transactions.length === 0) return 0

    const seenCount = await SeenJournal.query().count('* as total').first()
    const firstRun = Number(seenCount?.$extras.total ?? 0) === 0
    const seen = new Set(
      (
        await SeenJournal.query()
          .whereIn(
            'journal_id',
            transactions.map((t) => t.transaction_journal_id)
          )
          .select('journal_id')
      ).map((row) => row.journalId)
    )

    let posted = 0
    let firstError: unknown = null
    for (const transaction of transactions) {
      if (seen.has(transaction.transaction_journal_id)) continue
      try {
        // Premier lancement : on ne poste pas tout l'historique des 7 jours.
        // Seuls les journaux des dernières 24 h donnent lieu à une alerte, les
        // plus anciens sont simplement marqués comme vus.
        if (firstRun && Date.now() - Date.parse(transaction.date) > DAY_MS) {
          await this.markSeen(transaction, 'clean')
          continue
        }
        if (await this.process(transaction)) posted++
      } catch (error) {
        firstError ??= error
      }
    }
    if (firstError) throw firstError
    return posted
  }

  /**
   * Alerte F1, puis repérage des dépenses inhabituelles (U3, idempotent de
   * son côté). Vrai si un message a été posté.
   */
  async process(transaction: Transaction): Promise<boolean> {
    if (transaction.type !== 'withdrawal') return false
    const alerted = await this.alert(transaction)
    const unusual = await this.anomalies.check(transaction)
    return alerted || unusual
  }

  /**
   * Classe la transaction et poste l'alerte F1 si besoin.
   */
  private async alert(transaction: Transaction): Promise<boolean> {
    const { alertThreshold, bankRawPrefixes } = await this.settings.all()
    const classification = classify(transaction, alertThreshold, bankRawPrefixes)
    if (!(await this.markSeen(transaction, OUTCOMES[classification.kind]))) return false
    if (classification.kind === 'clean') return false

    const tr = await translator()
    const message =
      classification.kind === 'review'
        ? pendingAlert(transaction, await this.choices(), classification.reasons, tr)
        : largeExpenseAlert(transaction, alertThreshold, tr)

    let sent
    try {
      sent = await this.notifier.send({ ...message, channel: 'finances' })
    } catch (error) {
      // Envoi raté : on libère le journal pour que le passage horaire réessaie.
      await SeenJournal.query().where('journal_id', transaction.transaction_journal_id).delete()
      throw error
    }

    if (classification.kind === 'review') {
      await AlertMessage.create({
        journalId: transaction.transaction_journal_id,
        groupId: transaction.group_id,
        channelId: sent.channelId,
        messageId: sent.messageId,
        description: transaction.description,
        budgetName: transaction.budget_name,
        status: 'pending',
      })
    }
    logger.info(
      { journalId: transaction.transaction_journal_id, kind: classification.kind },
      'alerte postée'
    )
    return true
  }

  /**
   * Message d'alerte résolue, relu depuis Firefly.
   */
  async resolvedMessage(
    journalId: string,
    resolution: string,
    userMention: string,
    tone: 'success' | 'neutral' = 'success'
  ): Promise<Message> {
    const tr = await translator()
    const transaction = await this.firefly.getJournal(journalId)
    if (!transaction) return deletedAlert(resolution, userMention, tr)
    return resolvedAlert(transaction, await this.choices(), resolution, userMention, tone, tr)
  }

  /**
   * Choix d'un budget dans la liste déroulante.
   */
  async assignBudget(
    journalId: string,
    budgetId: string,
    user: InteractionUser
  ): Promise<InteractionResult> {
    const tr = await translator()
    let budget = await this.catalog.budget(budgetId)
    if (!budget) {
      await this.catalog.invalidate()
      budget = await this.catalog.budget(budgetId)
    }
    if (!budget) return ephemeral(tr.t('alerts.errors.budgetGone'))

    const alert = await AlertMessage.findBy('journal_id', journalId)
    const resolution = tr.t('alerts.resolution.budget', { budget: budget.name })
    if (!alert || !(await AlertMessage.claim(journalId, 'handled', user.id, resolution))) {
      return ephemeral(tr.t('alerts.errors.alreadyHandled'))
    }

    try {
      await this.setBudget(alert.groupId, journalId, budget.id)
    } catch (error) {
      await AlertMessage.release(journalId)
      throw error
    }
    return {
      type: 'update',
      message: await this.resolvedMessage(journalId, resolution, user.mention),
    }
  }

  /**
   * Choix d'une catégorie. Si l'opération n'a pas encore de budget et que la
   * catégorie en a un (`/category budget`), il est affecté aussi et
   * l'alerte est traitée ; sinon l'alerte reste ouverte (budget à choisir).
   */
  async assignCategory(
    journalId: string,
    categoryId: string,
    user: InteractionUser
  ): Promise<InteractionResult> {
    const tr = await translator()
    let category = await this.catalog.category(categoryId)
    if (!category) {
      await this.catalog.invalidate()
      category = await this.catalog.category(categoryId)
    }
    if (!category) return ephemeral(tr.t('alerts.errors.categoryGone'))

    const alert = await AlertMessage.findBy('journal_id', journalId)
    if (!alert || alert.status !== 'pending') return ephemeral(tr.t('alerts.errors.alreadyHandled'))
    const transaction = await this.firefly.getJournal(journalId)
    if (!transaction) return ephemeral(tr.t('alerts.errors.transactionGone'))

    const budgetName = transaction.budget_id
      ? null
      : budgetOfCategory(category.name, await this.categories.load())
    const budget = budgetName ? await this.catalog.budgetByName(budgetName) : null

    if (!budget) {
      await this.firefly.updateJournal(alert.groupId, journalId, { category_id: category.id })
      return { type: 'update', message: await this.pendingMessage(journalId, tr) }
    }

    const resolution = tr.t('alerts.resolution.categoryAndBudget', {
      category: category.name,
      budget: budget.name,
    })
    if (!(await AlertMessage.claim(journalId, 'handled', user.id, resolution))) {
      return ephemeral(tr.t('alerts.errors.alreadyHandled'))
    }
    try {
      await this.firefly.updateJournal(alert.groupId, journalId, {
        category_id: category.id,
        budget_id: budget.id,
      })
    } catch (error) {
      await AlertMessage.release(journalId)
      throw error
    }
    return {
      type: 'update',
      message: await this.resolvedMessage(journalId, resolution, user.mention),
    }
  }

  /**
   * Alerte encore ouverte, relue depuis Firefly (après un choix de catégorie).
   */
  private async pendingMessage(journalId: string, tr: Translator): Promise<Message> {
    const transaction = await this.firefly.getJournal(journalId)
    if (!transaction) return deletedAlert(tr.t('alerts.resolution.categoryChanged'), '—', tr)
    const { alertThreshold, bankRawPrefixes } = await this.settings.all()
    const classification = classify(transaction, alertThreshold, bankRawPrefixes)
    const reasons = classification.kind === 'review' ? classification.reasons : []
    return pendingAlert(transaction, await this.choices(), reasons, tr)
  }

  /**
   * Budgets actifs et catégories de dépense (triées comme la configuration).
   */
  private async choices(): Promise<AlertChoices> {
    const [budgets, categories] = await Promise.all([
      this.catalog.activeBudgets(),
      this.catalog.categories().catch(() => []),
    ])
    return {
      budgets,
      categories: orderExpenseCategories(categories, await this.categories.load()),
      suggest: this.ai.isConfigured && (await this.settings.get('ai')).enabled.suggestions,
    }
  }

  /**
   * Bouton « Appliquer » d'une suggestion IA : budget et catégorie affectés en
   * une seule mise à jour, alerte d'origine éditée (la réponse est éphémère).
   */
  async applySuggestion(
    journalId: string,
    names: { budget: string | null; category: string | null },
    user: InteractionUser
  ): Promise<InteractionResult> {
    const tr = await translator()
    const [budget, category] = await Promise.all([
      names.budget ? this.catalog.budgetByName(names.budget) : null,
      names.category ? this.catalog.categoryByName(names.category) : null,
    ])
    if (names.budget && !budget) return ephemeral(tr.t('alerts.errors.budgetGone'))
    if (names.category && !category) return ephemeral(tr.t('alerts.errors.categoryGone'))
    if (!budget && !category) return ephemeral(tr.t('ai.suggestions.nothingToApply'))

    const details = [
      category ? tr.t('ai.suggestions.categoryResolution', { category: category.name }) : null,
      budget ? tr.t('alerts.resolution.budget', { budget: budget.name }) : null,
    ].filter((part): part is string => part !== null)
    const resolution = tr.t('ai.suggestions.resolution', { details: details.join(' · ') })

    const alert = await AlertMessage.findBy('journal_id', journalId)
    if (!alert || !(await AlertMessage.claim(journalId, 'handled', user.id, resolution))) {
      return ephemeral(tr.t('alerts.errors.alreadyHandled'))
    }
    try {
      await this.firefly.updateJournal(alert.groupId, journalId, {
        ...(budget ? { budget_id: budget.id } : {}),
        ...(category ? { category_id: category.id } : {}),
      })
    } catch (error) {
      await AlertMessage.release(journalId)
      throw error
    }

    await this.refreshAlert(alert, resolution, user.mention)
    return ephemeral(tr.t('ai.suggestions.applied', { resolution: details.join(' · ') }))
  }

  /**
   * Réédite le message d'alerte d'origine (action lancée depuis une réponse
   * éphémère). Un échec Discord n'annule pas l'action faite dans Firefly.
   */
  async refreshAlert(alert: AlertMessage, resolution: string, userMention: string): Promise<void> {
    try {
      await this.notifier.edit(
        { channelId: alert.channelId, messageId: alert.messageId },
        await this.resolvedMessage(alert.journalId, resolution, userMention)
      )
    } catch (error) {
      logger.warn({ err: error, journalId: alert.journalId }, 'alerte d’origine non éditée')
    }
  }

  /**
   * Bouton Ignorer : alerte marquée traitée, rien ne change dans Firefly.
   */
  async ignore(journalId: string, user: InteractionUser): Promise<InteractionResult> {
    const tr = await translator()
    const resolution = tr.t('alerts.resolution.ignored')
    if (!(await AlertMessage.claim(journalId, 'ignored', user.id, resolution))) {
      return ephemeral(tr.t('alerts.errors.alreadyHandled'))
    }
    return {
      type: 'update',
      message: await this.resolvedMessage(journalId, resolution, user.mention, 'neutral'),
    }
  }

  /**
   * Affecte un budget à un journal. Firefly supprime les splits absents du
   * tableau envoyé : pour un groupe à plusieurs splits, on les renvoie tous.
   */
  private async setBudget(groupId: string, journalId: string, budgetId: string): Promise<void> {
    await this.firefly.updateJournal(groupId, journalId, { budget_id: budgetId })
  }

  /**
   * Inscription atomique dans `seen_journals` ; faux si déjà vu.
   */
  private async markSeen(transaction: Transaction, outcome: SeenOutcome): Promise<boolean> {
    return insertIfAbsent(SeenJournal, {
      journalId: transaction.transaction_journal_id,
      groupId: transaction.group_id,
      outcome,
    })
  }
}

function ephemeral(text: string): InteractionResult {
  return {
    type: 'reply',
    ephemeral: true,
    message: { embeds: [{ description: text, color: Colors.neutral }] },
  }
}
