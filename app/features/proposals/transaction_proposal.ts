import { inject } from '@adonisjs/core'
import { transactionUrl } from '#config/bot'
import { FireflyApiError, FireflyClient } from '#services/firefly_client'
import { FireflyCatalog, type NamedRef } from '#services/firefly_catalog'
import { SettingsService } from '#services/settings_service'
import { clip } from '#lib/format'
import type { Translator } from '#lib/i18n'
import { addDays, today } from '#lib/period'
import {
  ProposalInvalidError,
  type ProposalOutcome,
  type ProposalPreview,
  type ProposalType,
} from '#features/proposals/types'

/*
 * A2 — ajouter une opération (retrait depuis le compte courant réglé,
 * espèces comprises). Exécution : `storeWithdrawal`.
 */

export const TRANSACTION_LIMITS = {
  minAmount: 0.01,
  maxAmount: 10_000,
  /** Date d'opération : dans les 90 derniers jours, jamais dans le futur. */
  maxAgeDays: 90,
  descriptionLength: 255,
} as const

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Entrée brute (sortie de l'IA ou de la commande) : noms, pas d'identifiants. */
export interface TransactionInput {
  amount: unknown
  date: unknown
  description: unknown
  budget?: unknown
  category?: unknown
}

export interface TransactionPayload {
  amount: number
  date: string
  description: string
  account: NamedRef
  budget: NamedRef | null
  category: NamedRef | null
}

function isValidDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false
  const parsed = new Date(`${value}T12:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** Montant arrondi au centime, dans les bornes ; lève sinon. */
export function checkAmount(value: unknown): number {
  const amount = typeof value === 'number' ? value : Number.NaN
  const rounded = Math.round(amount * 100) / 100
  if (
    !Number.isFinite(rounded) ||
    rounded < TRANSACTION_LIMITS.minAmount ||
    rounded > TRANSACTION_LIMITS.maxAmount
  ) {
    throw new ProposalInvalidError('proposals.transaction.invalid.amount', {
      min: TRANSACTION_LIMITS.minAmount,
      max: TRANSACTION_LIMITS.maxAmount,
    })
  }
  return rounded
}

/** Date `AAAA-MM-JJ` entre aujourd'hui − 90 jours et aujourd'hui ; lève sinon. */
export function checkDate(value: unknown, now: Date = new Date()): string {
  if (typeof value !== 'string' || !isValidDate(value.trim())) {
    throw new ProposalInvalidError('proposals.transaction.invalid.date')
  }
  const date = value.trim()
  const current = today(now)
  if (date > current) throw new ProposalInvalidError('proposals.transaction.invalid.future')
  if (date < addDays(current, -TRANSACTION_LIMITS.maxAgeDays)) {
    throw new ProposalInvalidError('proposals.transaction.invalid.tooOld', {
      days: TRANSACTION_LIMITS.maxAgeDays,
    })
  }
  return date
}

function checkDescription(value: unknown): string {
  const description = typeof value === 'string' ? value.trim() : ''
  if (!description) throw new ProposalInvalidError('expense.errors.description')
  return clip(description, TRANSACTION_LIMITS.descriptionLength)
}

function isDuplicateError(error: unknown): boolean {
  return (
    error instanceof FireflyApiError && error.status === 422 && /duplicate/i.test(error.details)
  )
}

@inject()
export default class TransactionProposal implements ProposalType<TransactionPayload> {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog,
    private readonly settings: SettingsService
  ) {}

  /**
   * Bornes de montant et de date, description non vide. Budget et catégorie
   * hors des listes Firefly → aucun (l'IA a pu inventer un nom).
   */
  async validate(raw: unknown): Promise<TransactionPayload> {
    const input = (raw ?? {}) as TransactionInput
    const amount = checkAmount(input.amount)
    const date = checkDate(input.date)
    const description = checkDescription(input.description)
    const account = await this.checkingAccount()
    const [budget, category] = await Promise.all([
      typeof input.budget === 'string' && input.budget.trim()
        ? this.catalog.budgetByName(input.budget)
        : null,
      typeof input.category === 'string' && input.category.trim()
        ? this.catalog.categoryByName(input.category)
        : null,
    ])
    return { amount, date, description, account, budget, category }
  }

  /**
   * Avant exécution : bornes, compte courant, budget et catégorie toujours
   * existants (un nom disparu entre-temps fait échouer la proposition).
   */
  async revalidate(payload: TransactionPayload): Promise<TransactionPayload> {
    checkAmount(payload.amount)
    checkDate(payload.date)
    checkDescription(payload.description)
    await this.catalog.invalidate()
    const account = await this.checkingAccount()
    if (account.id !== payload.account.id) {
      throw new ProposalInvalidError('proposals.transaction.invalid.accountChanged', {
        account: payload.account.name,
      })
    }
    if (payload.budget && !(await this.catalog.budget(payload.budget.id))) {
      throw new ProposalInvalidError('alerts.errors.budgetGone')
    }
    if (payload.category && !(await this.catalog.category(payload.category.id))) {
      throw new ProposalInvalidError('alerts.errors.categoryGone')
    }
    return payload
  }

  preview(p: TransactionPayload, tr: Translator): ProposalPreview {
    const none = tr.t('proposals.none')
    return {
      title: tr.t('proposals.transaction.title', { amount: tr.money(p.amount) }),
      description: p.description,
      fields: [
        { name: tr.t('proposals.transaction.amount'), value: tr.money(p.amount), inline: true },
        { name: tr.t('proposals.transaction.date'), value: tr.date(p.date), inline: true },
        { name: tr.t('proposals.transaction.account'), value: p.account.name, inline: true },
        { name: tr.t('proposals.transaction.budget'), value: p.budget?.name ?? none, inline: true },
        {
          name: tr.t('proposals.transaction.category'),
          value: p.category?.name ?? none,
          inline: true,
        },
      ],
    }
  }

  summary(p: TransactionPayload, tr: Translator): string {
    return tr.t('proposals.transaction.summary', {
      amount: tr.money(p.amount),
      description: p.description,
      date: tr.date(p.date),
    })
  }

  async apply(p: TransactionPayload, tr: Translator): Promise<ProposalOutcome> {
    try {
      const transaction = await this.firefly.storeWithdrawal({
        type: 'withdrawal',
        date: p.date,
        amount: p.amount.toFixed(2),
        description: p.description,
        source_id: p.account.id,
        destination_name: p.description,
        budget_id: p.budget?.id,
        category_id: p.category?.id,
      })
      return {
        title: tr.t('expense.created.title', { amount: tr.money(p.amount) }),
        summary: this.summary(p, tr),
        url: transactionUrl(transaction.group_id),
        data: { groupId: transaction.group_id, journalId: transaction.transaction_journal_id },
      }
    } catch (error) {
      if (isDuplicateError(error)) throw new ProposalInvalidError('expense.errors.duplicate')
      throw error
    }
  }

  /** Compte courant réglé (`/config checking-account`), comme `/expense`. */
  private async checkingAccount(): Promise<NamedRef> {
    const name = await this.settings.get('checkingAccount')
    if (!name) throw new ProposalInvalidError('expense.errors.noCheckingAccount')
    const account = (await this.catalog.assetAccounts()).find((a) => a.name === name)
    if (!account)
      throw new ProposalInvalidError('expense.errors.accountNotFound', { account: name })
    return account
  }
}
