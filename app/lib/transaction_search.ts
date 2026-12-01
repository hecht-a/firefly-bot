import { sameMerchantAs } from '#lib/merchant'
import type { Transaction } from '#types/firefly'

/*
 * Recherche de transactions côté bot (fonctions pures), partagée par l'outil
 * `search_transactions` de `/advice` et le classement en lot (A3).
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export const TRANSACTION_TYPES = ['withdrawal', 'deposit', 'all'] as const
export type TransactionTypeFilter = (typeof TRANSACTION_TYPES)[number]

export interface TransactionSearch {
  start: string
  end: string
  type: TransactionTypeFilter
  budget?: string
  category?: string
  merchant?: string
}

/** Date `AAAA-MM-JJ` existante. */
export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false
  const date = new Date(`${value}T12:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

const sameText = (a: string | null | undefined, b: string) =>
  (a ?? '').trim().toLowerCase() === b.toLowerCase()

/**
 * Filtres côté bot : budget et catégorie par nom exact (casse ignorée),
 * commerçant reconnu comme les anomalies (`sameMerchantAs`) ou par inclusion
 * dans le commerçant ou le libellé.
 */
export function filterTransactions(
  transactions: Transaction[],
  search: TransactionSearch
): Transaction[] {
  const merchant = search.merchant?.toLowerCase()
  const sameMerchant = search.merchant
    ? sameMerchantAs({ description: search.merchant, destination_name: search.merchant })
    : null
  return transactions.filter((t) => {
    if (search.type !== 'all' && t.type !== search.type) return false
    if (search.budget && !sameText(t.budget_name, search.budget)) return false
    if (search.category && !sameText(t.category_name, search.category)) return false
    if (merchant) {
      const counterparty = t.type === 'deposit' ? t.source_name : t.destination_name
      const included =
        (counterparty ?? '').toLowerCase().includes(merchant) ||
        t.description.toLowerCase().includes(merchant)
      if (!included && !sameMerchant!(t)) return false
    }
    return true
  })
}
