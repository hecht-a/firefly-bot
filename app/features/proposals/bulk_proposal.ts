import { inject } from '@adonisjs/core'
import logger from '@adonisjs/core/services/logger'
import { filterTransactions, isValidIsoDate } from '#lib/transaction_search'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog, type NamedRef } from '#services/firefly_catalog'
import { redact } from '#services/ai/redact'
import { clip } from '#lib/format'
import type { Translator } from '#lib/i18n'
import { daysBetween } from '#lib/period'
import {
  asObject,
  knownBudget,
  knownCategory,
  optionalText,
  stillBudget,
  stillCategory,
} from '#features/proposals/checks'
import {
  ProposalInvalidError,
  type ProposalOutcome,
  type ProposalPreview,
  type ProposalType,
} from '#features/proposals/types'
import type { JournalFields, Transaction } from '#types/firefly'

/*
 * A3 — classer en lot. L'IA donne des critères (période, commerçant, budget
 * ou catégorie actuels, non classées seulement) ; le bot résout lui-même la
 * liste des retraits et garde l'état « avant » de chacun. Exécution :
 * `updateJournal` par opération, en ignorant celles modifiées entre-temps.
 */

export const BULK_LIMITS = {
  maxTransactions: 50,
  maxRangeDays: 366,
  /** Lignes détaillées sur la carte. */
  previewLines: 10,
} as const

const DESCRIPTION_MAX_CHARS = 50

export interface BulkItem {
  journalId: string
  groupId: string
  date: string
  amount: number
  description: string
  budget: NamedRef | null
  category: NamedRef | null
}

export interface BulkPayload {
  start: string
  end: string
  setBudget: NamedRef | null
  setCategory: NamedRef | null
  items: BulkItem[]
  total: number
}

export interface BulkCriteria {
  start: string
  end: string
  merchant?: string
  budgetFilter?: string
  categoryFilter?: string
  onlyUnclassified: boolean
}

const ref = (id: string | null | undefined, name: string | null | undefined): NamedRef | null =>
  id ? { id: String(id), name: name ?? String(id) } : null

const sameId = (a: string | null | undefined, b: string | null | undefined) =>
  (a ? String(a) : null) === (b ? String(b) : null)

const round2 = (value: number) => Math.round(value * 100) / 100

function checkDate(value: string | undefined, key: string): string {
  if (!value || !isValidIsoDate(value)) {
    throw new ProposalInvalidError('proposals.bulk.invalid.date', { key })
  }
  return value
}

/**
 * Retraits à reclasser : critères de recherche, puis on écarte ceux déjà
 * classés comme demandé, et, avec `onlyUnclassified`, ceux qui ont déjà un
 * budget (si `setBudget`) ou une catégorie (si `setCategory`).
 */
export function selectTransactions(
  transactions: Transaction[],
  criteria: BulkCriteria,
  target: { budget: NamedRef | null; category: NamedRef | null }
): Transaction[] {
  return filterTransactions(transactions, {
    start: criteria.start,
    end: criteria.end,
    type: 'withdrawal',
    merchant: criteria.merchant,
    budget: criteria.budgetFilter,
    category: criteria.categoryFilter,
  }).filter((t) => {
    if (criteria.onlyUnclassified) {
      if (target.budget && t.budget_id) return false
      if (target.category && t.category_id) return false
    }
    const budgetDone = !target.budget || sameId(t.budget_id, target.budget.id)
    const categoryDone = !target.category || sameId(t.category_id, target.category.id)
    return !(budgetDone && categoryDone)
  })
}

@inject()
export default class BulkProposal implements ProposalType<BulkPayload> {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog
  ) {}

  async validate(raw: unknown): Promise<BulkPayload> {
    const input = asObject(raw)
    const start = checkDate(optionalText(input, 'start'), 'start')
    const end = checkDate(optionalText(input, 'end'), 'end')
    if (end < start) throw new ProposalInvalidError('proposals.bulk.invalid.order')
    if (daysBetween(start, end) > BULK_LIMITS.maxRangeDays) {
      throw new ProposalInvalidError('proposals.bulk.invalid.range', {
        days: BULK_LIMITS.maxRangeDays,
      })
    }
    const setBudgetName = optionalText(input, 'set_budget')
    const setCategoryName = optionalText(input, 'set_category')
    if (!setBudgetName && !setCategoryName) {
      throw new ProposalInvalidError('proposals.bulk.invalid.nothing')
    }
    const setBudget = setBudgetName ? await knownBudget(this.catalog, setBudgetName) : null
    const setCategory = setCategoryName ? await knownCategory(this.catalog, setCategoryName) : null

    // Filtres : noms connus aussi (une faute de frappe ne doit pas tout vider).
    const budgetFilter = optionalText(input, 'budget_filter')
    const categoryFilter = optionalText(input, 'category_filter')
    if (budgetFilter) await knownBudget(this.catalog, budgetFilter)
    if (categoryFilter) await knownCategory(this.catalog, categoryFilter)
    const onlyUnclassified = input.only_unclassified === true

    const all = await this.firefly.listTransactions({ type: 'withdrawal', start, end })
    const selected = selectTransactions(
      all,
      {
        start,
        end,
        merchant: optionalText(input, 'merchant'),
        budgetFilter,
        categoryFilter,
        onlyUnclassified,
      },
      { budget: setBudget, category: setCategory }
    )
    if (!selected.length) throw new ProposalInvalidError('proposals.bulk.invalid.empty')
    if (selected.length > BULK_LIMITS.maxTransactions) {
      throw new ProposalInvalidError('proposals.bulk.invalid.tooMany', {
        count: selected.length,
        max: BULK_LIMITS.maxTransactions,
      })
    }
    const items = selected
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((t) => ({
        journalId: t.transaction_journal_id,
        groupId: t.group_id,
        date: t.date.slice(0, 10),
        amount: round2(Math.abs(Number.parseFloat(t.amount) || 0)),
        description: redact(clip(t.description, DESCRIPTION_MAX_CHARS)),
        budget: ref(t.budget_id, t.budget_name),
        category: ref(t.category_id, t.category_name),
      }))
    return {
      start,
      end,
      setBudget,
      setCategory,
      items,
      total: round2(items.reduce((sum, i) => sum + i.amount, 0)),
    }
  }

  /** Budget et catégorie cibles toujours existants, bornes toujours respectées. */
  async revalidate(payload: BulkPayload): Promise<BulkPayload> {
    if (!payload.items.length || payload.items.length > BULK_LIMITS.maxTransactions) {
      throw new ProposalInvalidError('proposals.bulk.invalid.tooMany', {
        count: payload.items.length,
        max: BULK_LIMITS.maxTransactions,
      })
    }
    await this.catalog.invalidate()
    await stillBudget(this.catalog, payload.setBudget)
    await stillCategory(this.catalog, payload.setCategory)
    return payload
  }

  preview(p: BulkPayload, tr: Translator): ProposalPreview {
    const none = tr.t('proposals.none')
    const current = (item: BulkItem) =>
      [
        p.setBudget ? (item.budget?.name ?? none) : null,
        p.setCategory ? (item.category?.name ?? none) : null,
      ]
        .filter((v) => v !== null)
        .join(' / ')
    const target = [p.setBudget?.name, p.setCategory?.name].filter(Boolean).join(' / ')
    const lines = p.items
      .slice(0, BULK_LIMITS.previewLines)
      .map(
        (i) =>
          `${tr.date(i.date)} · ${tr.money(i.amount)} · ${i.description} : ${current(i)} → ${target}`
      )
    const rest = p.items.length - lines.length
    if (rest > 0) lines.push(tr.t('proposals.bulk.more', { count: rest }))
    return {
      title: tr.t('proposals.bulk.title', { count: p.items.length }),
      description: tr.t('proposals.bulk.description', {
        start: tr.date(p.start),
        end: tr.date(p.end),
      }),
      fields: [
        { name: tr.t('proposals.bulk.count'), value: String(p.items.length), inline: true },
        { name: tr.t('proposals.bulk.total'), value: tr.money(p.total), inline: true },
        { name: tr.t('proposals.bulk.budget'), value: p.setBudget?.name ?? '—', inline: true },
        { name: tr.t('proposals.bulk.category'), value: p.setCategory?.name ?? '—', inline: true },
        { name: tr.t('proposals.bulk.list'), value: clip(lines.join('\n'), 1024) },
      ],
    }
  }

  summary(p: BulkPayload, tr: Translator): string {
    return tr.t('proposals.bulk.summary', {
      count: p.items.length,
      total: tr.money(p.total),
      target: [p.setBudget?.name, p.setCategory?.name].filter(Boolean).join(' / '),
    })
  }

  /**
   * Chaque opération est relue : budget ou catégorie changés depuis la
   * proposition (ou opération supprimée) → ignorée. Un échec unitaire
   * n'arrête pas le lot ; si tout échoue, la proposition passe en échec.
   */
  async apply(p: BulkPayload, tr: Translator): Promise<ProposalOutcome> {
    const fields: JournalFields = {
      ...(p.setBudget ? { budget_id: p.setBudget.id } : {}),
      ...(p.setCategory ? { category_id: p.setCategory.id } : {}),
    }
    let applied = 0
    let skipped = 0
    let failed = 0
    for (const item of p.items) {
      try {
        const current = await this.firefly.getJournal(item.journalId)
        if (
          !current ||
          !sameId(current.budget_id, item.budget?.id) ||
          !sameId(current.category_id, item.category?.id)
        ) {
          skipped++
          continue
        }
        await this.firefly.updateJournal(current.group_id, item.journalId, fields)
        applied++
      } catch (error) {
        logger.warn(
          { err: error, journalId: item.journalId },
          'classement en lot : opération en échec'
        )
        failed++
      }
    }
    if (failed && !applied && !skipped) {
      throw new ProposalInvalidError('proposals.bulk.allFailed', { count: failed })
    }
    const counts = tr.t('proposals.bulk.result', { applied, skipped, failed })
    return {
      title: tr.t('proposals.bulk.doneTitle', { count: applied }),
      summary: `${this.summary(p, tr)} — ${counts}`,
      fields: [{ name: tr.t('proposals.bulk.resultLabel'), value: counts }],
      data: { applied, skipped, failed },
    }
  }
}
