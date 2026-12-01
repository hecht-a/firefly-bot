/**
 * Types de l'API Firefly III v1 utilisés par le bot.
 *
 * Volontairement restreints aux champs exploités : la spec complète est
 * générée dans `app/types/firefly_api.d.ts` (`pnpm firefly:types`) et sert de
 * référence pour vérifier ces types.
 */

export type TransactionType =
  'withdrawal' | 'deposit' | 'transfer' | 'reconciliation' | 'opening balance'

export type AccountType = 'asset' | 'expense' | 'revenue' | 'liability' | 'liabilities'

export interface Resource<T> {
  type: string
  id: string
  attributes: T
}

export interface Pagination {
  total: number
  count: number
  per_page: number
  current_page: number
  total_pages: number
}

export interface ListResponse<T> {
  data: Resource<T>[]
  meta?: { pagination?: Pagination }
}

export interface SingleResponse<T> {
  data: Resource<T>
}

/** Une ligne (journal) d'un groupe de transactions. */
export interface TransactionSplit {
  transaction_journal_id: string
  type: TransactionType
  date: string
  amount: string
  description: string
  currency_code?: string
  source_id: string | null
  source_name: string | null
  destination_id: string | null
  destination_name: string | null
  budget_id: string | null
  budget_name: string | null
  category_id?: string | null
  category_name?: string | null
  bill_id: string | null
  bill_name: string | null
  tags?: string[]
  notes?: string | null
}

export interface TransactionGroup {
  group_title: string | null
  created_at?: string
  updated_at?: string
  transactions: TransactionSplit[]
}

/** Transaction aplatie : un journal avec l'ID de son groupe. */
export interface Transaction extends TransactionSplit {
  group_id: string
  /** Date de création du groupe dans Firefly (pas la date de l'opération). */
  group_created_at?: string | null
}

export interface Account {
  name: string
  type: string
  active: boolean
  current_balance: string
  currency_code?: string
  account_role?: string | null
  include_net_worth?: boolean
  order?: number | null
}

export interface BudgetSpent {
  sum: string
  currency_code?: string
}

export interface Budget {
  name: string
  active: boolean
  order?: number
  spent?: BudgetSpent[]
}

export interface BudgetLimit {
  start: string
  end: string
  amount: string
  budget_id: string
  spent?: string | BudgetSpent[] | null
  currency_code?: string
}

export interface Bill {
  name: string
  active: boolean
  amount_min: string
  amount_max: string
  date: string
  repeat_freq: 'weekly' | 'monthly' | 'quarterly' | 'half-year' | 'yearly'
  skip: number
  next_expected_match?: string | null
  pay_dates?: string[]
  paid_dates?: { transaction_group_id: string; transaction_journal_id: string; date: string }[]
}

/** Création d'un budget (`BudgetStore`). */
export interface BudgetStoreInput {
  name: string
  active?: boolean
  fire_webhooks: boolean
}

/** Création d'une limite de budget (`BudgetLimitStore`, route `/budgets/{id}/limits`). */
export interface BudgetLimitStoreInput {
  start: string
  end: string
  amount: string
  fire_webhooks: boolean
}

export interface PiggyBankAccount {
  account_id?: string
  name?: string
  current_amount?: string
}

export interface PiggyBank {
  name: string
  active?: boolean
  target_amount: string | null
  current_amount?: string
  start_date?: string
  target_date?: string | null
  accounts?: PiggyBankAccount[]
}

/**
 * Création d'une tirelire (`PiggyBankStore`). Le compte est envoyé sous `id`
 * (spec OpenAPI `PiggyBankAccountStore`) et sous `account_id` (nom lu par
 * Firefly dans sa requête de création) : la clé en trop est ignorée.
 */
export interface PiggyBankStoreInput {
  name: string
  accounts: { id: string; account_id: string; current_amount?: string }[]
  target_amount: string | null
  start_date: string
  target_date?: string | null
}

export interface RuleGroup {
  title: string
  active: boolean
  order?: number
}

export interface Category {
  name: string
  notes?: string | null
}

/** Champs modifiables d'un journal par le bot. */
export interface JournalFields {
  budget_id?: string
  category_id?: string
}

export interface RuleTrigger {
  type: string
  value: string
  active?: boolean
  stop_processing?: boolean
  prohibited?: boolean
}

export interface RuleAction {
  type: string
  value: string
  active?: boolean
  stop_processing?: boolean
}

export interface Rule {
  /** Position d'exécution dans le groupe (renvoyée par l'API, optionnelle à la création). */
  order?: number
  title: string
  rule_group_id: string
  trigger: 'store-journal' | 'update-journal'
  active: boolean
  strict: boolean
  stop_processing: boolean
  triggers: RuleTrigger[]
  actions: RuleAction[]
}

export interface Webhook {
  title: string
  url: string
  active: boolean
  secret?: string
  // Firefly 6.3+ : tableaux ; versions antérieures : chaînes
  trigger?: string
  response?: string
  delivery?: string
  triggers?: string[]
  responses?: string[]
  deliveries?: string[]
}

/** Série renvoyée par les endpoints `/chart/*` (clé = date ou libellé). */
export interface ChartDataSet {
  label: string
  currency_code?: string
  start_date?: string
  end_date?: string
  entries: Record<string, number | string>
}

/** Ligne renvoyée par les endpoints `/insight/*`. */
export interface InsightEntry {
  id?: string
  name?: string
  difference: string
  difference_float: number
  currency_code?: string
}

export interface StoreTransactionInput {
  type: 'withdrawal'
  date: string
  amount: string
  description: string
  source_id: string
  destination_name?: string
  budget_id?: string
  category_id?: string
}
