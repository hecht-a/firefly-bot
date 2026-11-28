import { inject } from '@adonisjs/core'
import logger from '@adonisjs/core/services/logger'
import botConfig from '#config/bot'
import { Notifier } from '#discord/notifier'
import type { InteractionUser } from '#discord/types'
import {
  deletedAlert,
  largeExpenseAlert,
  pendingAlert,
  resolvedAlert,
  type AlertReason,
} from '#embeds/transaction_alert'
import { isRawDescription } from '#lib/merchant'
import { lastDays } from '#lib/period'
import AlertMessage from '#models/alert_message'
import { insertIfAbsent } from '#models/budget_alert'
import SeenJournal, { type SeenOutcome } from '#models/seen_journal'
import { FireflyCatalog } from '#services/firefly_catalog'
import { FireflyClient } from '#services/firefly_client'
import type { SingleResponse, Transaction, TransactionGroup } from '#types/firefly'
import { Colors, type InteractionResult, type Message } from '#types/messages'

const DAY_MS = 24 * 60 * 60 * 1000

export type Classification =
  { kind: 'review'; reasons: AlertReason[] } | { kind: 'large' } | { kind: 'clean' }

/**
 * Classe un retrait : à trier (sans budget ou libellé brut), grosse dépense
 * propre (≥ seuil) ou rien à signaler. Les autres types ne sont jamais signalés.
 */
export function classify(transaction: Transaction, threshold: number): Classification {
  if (transaction.type !== 'withdrawal') return { kind: 'clean' }
  const reasons: AlertReason[] = []
  if (!transaction.budget_id) reasons.push('no_budget')
  if (isRawDescription(transaction.description)) reasons.push('raw_label')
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
    private readonly catalog: FireflyCatalog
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
   * Classe la transaction et poste l'alerte si besoin. Vrai si un message a été posté.
   */
  async process(transaction: Transaction): Promise<boolean> {
    if (transaction.type !== 'withdrawal') return false
    const classification = classify(transaction, botConfig.alertThreshold)
    if (!(await this.markSeen(transaction, OUTCOMES[classification.kind]))) return false
    if (classification.kind === 'clean') return false

    const message =
      classification.kind === 'review'
        ? pendingAlert(transaction, await this.catalog.activeBudgets(), classification.reasons)
        : largeExpenseAlert(transaction, botConfig.alertThreshold)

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
    const transaction = await this.firefly.getJournal(journalId)
    if (!transaction) return deletedAlert(resolution, userMention)
    return resolvedAlert(
      transaction,
      await this.catalog.activeBudgets(),
      resolution,
      userMention,
      tone
    )
  }

  /**
   * Choix d'un budget dans la liste déroulante.
   */
  async assignBudget(
    journalId: string,
    budgetId: string,
    user: InteractionUser
  ): Promise<InteractionResult> {
    let budget = await this.catalog.budget(budgetId)
    if (!budget) {
      await this.catalog.invalidate()
      budget = await this.catalog.budget(budgetId)
    }
    if (!budget) return ephemeral('❌ Ce budget n’existe plus dans Firefly.')

    const alert = await AlertMessage.findBy('journal_id', journalId)
    const resolution = `Budget : ${budget.name}`
    if (!alert || !(await AlertMessage.claim(journalId, 'handled', user.id, resolution))) {
      return ephemeral('Cette alerte a déjà été traitée.')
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
   * Bouton Ignorer : alerte marquée traitée, rien ne change dans Firefly.
   */
  async ignore(journalId: string, user: InteractionUser): Promise<InteractionResult> {
    if (!(await AlertMessage.claim(journalId, 'ignored', user.id, 'Ignorée'))) {
      return ephemeral('Cette alerte a déjà été traitée.')
    }
    return {
      type: 'update',
      message: await this.resolvedMessage(journalId, 'Ignorée', user.mention, 'neutral'),
    }
  }

  /**
   * Affecte un budget à un journal. Firefly supprime les splits absents du
   * tableau envoyé : pour un groupe à plusieurs splits, on les renvoie tous.
   */
  private async setBudget(groupId: string, journalId: string, budgetId: string): Promise<void> {
    const group = await this.firefly.request<SingleResponse<TransactionGroup>>(
      'GET',
      `/transactions/${groupId}`
    )
    const splits = group.data.attributes.transactions
    if (splits.length <= 1) {
      await this.firefly.setJournalBudget(groupId, journalId, budgetId)
      return
    }
    await this.firefly.request('PUT', `/transactions/${groupId}`, {
      body: {
        apply_rules: false,
        fire_webhooks: false,
        transactions: splits.map((split) => {
          const id = String(split.transaction_journal_id)
          return id === journalId
            ? { transaction_journal_id: id, budget_id: budgetId }
            : { transaction_journal_id: id }
        }),
      },
    })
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
