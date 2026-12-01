import { EventEmitter } from 'node:events'
import type { Logger } from '@adonisjs/core/logger'
import type { Secret } from '@adonisjs/core/helpers'
import type {
  Account,
  Bill,
  Budget,
  BudgetLimit,
  BudgetLimitStoreInput,
  BudgetStoreInput,
  Category,
  ChartDataSet,
  JournalFields,
  InsightEntry,
  ListResponse,
  PiggyBank,
  PiggyBankStoreInput,
  Resource,
  Rule,
  RuleGroup,
  SingleResponse,
  StoreTransactionInput,
  Transaction,
  TransactionGroup,
  TransactionType,
  Webhook,
} from '#types/firefly'

type Query = Record<string, string | number | boolean | string[] | undefined>

export interface FireflyClientConfig {
  baseUrl: string
  token: Secret<string>
  logger: Logger
  /** Nombre de tentatives pour une erreur réseau / 5xx / 429. */
  maxAttempts?: number
  /** Délai de base du backoff exponentiel, en ms. */
  baseDelayMs?: number
  timeoutMs?: number
}

/**
 * Réponse d'erreur de l'API (4xx hors 429) : inutile de réessayer.
 */
export class FireflyApiError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    readonly details: string
  ) {
    super(`Firefly a répondu ${status} sur ${path}`)
    this.name = 'FireflyApiError'
  }
}

/**
 * Firefly injoignable après toutes les tentatives (réseau, 5xx, 429).
 */
export class FireflyUnavailableError extends Error {
  constructor(
    readonly path: string,
    readonly reason: string
  ) {
    super(`Firefly injoignable (${path}) : ${reason}`)
    this.name = 'FireflyUnavailableError'
  }
}

const PAGE_SIZE = 100
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504])
/** Statuts où Firefly n'a pas traité la requête : un POST peut être rejoué. */
const NOT_PROCESSED_STATUS = new Set([429, 503])
/** Erreurs réseau survenues avant l'envoi de la requête. */
const NOT_SENT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
])

/**
 * Client HTTP typé de l'API Firefly III v1 : authentification par Personal
 * Access Token, pagination, retries avec backoff exponentiel.
 *
 * Émet `unavailable` (premier échec définitif) et `recovered` (premier succès
 * après un échec) pour qu'une seule erreur soit postée pendant une panne.
 */
export class FireflyClient extends EventEmitter<{
  unavailable: [FireflyUnavailableError]
  recovered: []
}> {
  /** `null` : pas encore d'appel dans ce process. */
  #available: boolean | null = null
  readonly #maxAttempts: number
  readonly #baseDelayMs: number
  readonly #timeoutMs: number

  constructor(private readonly config: FireflyClientConfig) {
    super()
    this.#maxAttempts = config.maxAttempts ?? 4
    this.#baseDelayMs = config.baseDelayMs ?? 1000
    this.#timeoutMs = config.timeoutMs ?? 30_000
  }

  get isAvailable(): boolean {
    return this.#available !== false
  }

  /* ------------------------------------------------------------------ */
  /* Transactions                                                         */
  /* ------------------------------------------------------------------ */

  /**
   * Transactions aplaties (un élément par journal) sur une période.
   */
  async listTransactions(params: {
    type?: TransactionType | 'all'
    start: string
    end: string
  }): Promise<Transaction[]> {
    const groups = await this.paginate<TransactionGroup>('/transactions', params)
    return flattenGroups(groups)
  }

  async listAccountTransactions(
    accountId: string,
    params: { type?: TransactionType | 'all'; start: string; end: string }
  ): Promise<Transaction[]> {
    const groups = await this.paginate<TransactionGroup>(
      `/accounts/${accountId}/transactions`,
      params
    )
    return flattenGroups(groups)
  }

  async listBudgetTransactions(
    budgetId: string,
    params: { type?: TransactionType | 'all'; start: string; end: string }
  ): Promise<Transaction[]> {
    const groups = await this.paginate<TransactionGroup>(
      `/budgets/${budgetId}/transactions`,
      params
    )
    return flattenGroups(groups)
  }

  async listBillTransactions(
    billId: string,
    params: { start: string; end: string }
  ): Promise<Transaction[]> {
    const groups = await this.paginate<TransactionGroup>(`/bills/${billId}/transactions`, params)
    return flattenGroups(groups)
  }

  /**
   * Journal précis (relu après le passage des règles). `null` s'il n'existe plus.
   */
  async getJournal(
    journalId: string,
    options: { retry?: boolean; timeoutMs?: number } = {}
  ): Promise<Transaction | null> {
    try {
      const res = await this.request<SingleResponse<TransactionGroup>>(
        'GET',
        `/transaction-journals/${journalId}`,
        { retry: options.retry, timeoutMs: options.timeoutMs }
      )
      return flattenGroups([res.data]).find((t) => t.transaction_journal_id === journalId) ?? null
    } catch (error) {
      if (error instanceof FireflyApiError && error.status === 404) return null
      throw error
    }
  }

  /**
   * Affecte un budget à un journal (sans toucher aux autres splits).
   */
  async setJournalBudget(groupId: string, journalId: string, budgetId: string): Promise<void> {
    await this.updateJournal(groupId, journalId, { budget_id: budgetId })
  }

  /**
   * Modifie un journal (budget, catégorie). Firefly supprime les splits absents
   * du tableau envoyé : pour un groupe à plusieurs splits, on les renvoie tous.
   */
  async updateJournal(groupId: string, journalId: string, fields: JournalFields): Promise<void> {
    const group = await this.request<SingleResponse<TransactionGroup>>(
      'GET',
      `/transactions/${groupId}`
    )
    const ids = group.data.attributes.transactions.map((s) => String(s.transaction_journal_id))
    const others = ids.filter((id) => id !== journalId)
    await this.request('PUT', `/transactions/${groupId}`, {
      body: {
        apply_rules: false,
        fire_webhooks: false,
        transactions: [
          { transaction_journal_id: journalId, ...fields },
          ...others.map((id) => ({ transaction_journal_id: id })),
        ],
      },
    })
  }

  async storeWithdrawal(input: StoreTransactionInput): Promise<Transaction> {
    const res = await this.request<SingleResponse<TransactionGroup>>('POST', '/transactions', {
      body: {
        error_if_duplicate_hash: true,
        apply_rules: true,
        fire_webhooks: false,
        transactions: [input],
      },
    })
    return flattenGroups([res.data])[0]
  }

  /* ------------------------------------------------------------------ */
  /* Comptes, budgets, abonnements                                        */
  /* ------------------------------------------------------------------ */

  async listAccounts(type: 'asset' | 'liabilities' | 'expense' | 'revenue' | 'all') {
    return this.paginate<Account>('/accounts', { type })
  }

  async listBudgets(period?: { start: string; end: string }) {
    return this.paginate<Budget>('/budgets', period ?? {})
  }

  async listBudgetLimits(budgetId: string, period: { start: string; end: string }) {
    return this.paginate<BudgetLimit>(`/budgets/${budgetId}/limits`, period)
  }

  async createBudget(input: BudgetStoreInput): Promise<Resource<Budget>> {
    const res = await this.request<SingleResponse<Budget>>('POST', '/budgets', { body: input })
    return res.data
  }

  async createBudgetLimit(
    budgetId: string,
    input: BudgetLimitStoreInput
  ): Promise<Resource<BudgetLimit>> {
    const res = await this.request<SingleResponse<BudgetLimit>>(
      'POST',
      `/budgets/${budgetId}/limits`,
      { body: input }
    )
    return res.data
  }

  /** Nouveau montant d'une limite existante (`BudgetLimitUpdate`). */
  async updateBudgetLimit(
    budgetId: string,
    limitId: string,
    input: { amount: string; fire_webhooks: boolean }
  ): Promise<Resource<BudgetLimit>> {
    const res = await this.request<SingleResponse<BudgetLimit>>(
      'PUT',
      `/budgets/${budgetId}/limits/${limitId}`,
      { body: input }
    )
    return res.data
  }

  async listPiggyBanks() {
    return this.paginate<PiggyBank>('/piggy-banks')
  }

  async createPiggyBank(input: PiggyBankStoreInput): Promise<Resource<PiggyBank>> {
    const res = await this.request<SingleResponse<PiggyBank>>('POST', '/piggy-banks', {
      body: input,
    })
    return res.data
  }

  async listBills(period?: { start: string; end: string }) {
    return this.paginate<Bill>('/bills', period ?? {})
  }

  /* ------------------------------------------------------------------ */
  /* Règles                                                               */
  /* ------------------------------------------------------------------ */

  async listRuleGroups() {
    return this.paginate<RuleGroup>('/rule-groups')
  }

  async listRulesInGroup(groupId: string) {
    return this.paginate<Rule>(`/rule-groups/${groupId}/rules`)
  }

  async createRule(rule: Rule): Promise<Resource<Rule>> {
    const res = await this.request<SingleResponse<Rule>>('POST', '/rules', { body: rule })
    return res.data
  }

  async updateRule(ruleId: string, rule: Rule & { order?: number }): Promise<void> {
    await this.request('PUT', `/rules/${ruleId}`, { body: rule })
  }

  async deleteRule(ruleId: string): Promise<void> {
    await this.request('DELETE', `/rules/${ruleId}`)
  }

  async createRuleGroup(title: string, order?: number): Promise<Resource<RuleGroup>> {
    const res = await this.request<SingleResponse<RuleGroup>>('POST', '/rule-groups', {
      body: { title, active: true, order },
    })
    return res.data
  }

  /**
   * Exécute toutes les règles d'un groupe sur une période (rejouable sans risque).
   */
  async triggerRuleGroup(groupId: string, params: { start: string; end: string }): Promise<void> {
    await this.request('POST', `/rule-groups/${groupId}/trigger`, {
      idempotent: true,
      query: { start: params.start, end: params.end },
    })
  }

  /* ------------------------------------------------------------------ */
  /* Catégories                                                           */
  /* ------------------------------------------------------------------ */

  async listCategories() {
    return this.paginate<Category>('/categories')
  }

  async createCategory(name: string): Promise<Resource<Category>> {
    const res = await this.request<SingleResponse<Category>>('POST', '/categories', {
      body: { name },
    })
    return res.data
  }

  /**
   * Exécute une règle sur les transactions d'une période (et de comptes donnés).
   */
  async triggerRule(
    ruleId: string,
    params: { start: string; end: string; accounts?: string[] }
  ): Promise<void> {
    await this.request('POST', `/rules/${ruleId}/trigger`, {
      idempotent: true,
      query: { start: params.start, end: params.end, accounts: params.accounts },
    })
  }

  /* ------------------------------------------------------------------ */
  /* Insight (rapports)                                                   */
  /* ------------------------------------------------------------------ */

  /**
   * `/insight/{kind}` (ex. `expense/total`, `income/total`, `expense/budget`).
   */
  async insight(kind: string, period: { start: string; end: string }): Promise<InsightEntry[]> {
    return this.request<InsightEntry[]>('GET', `/insight/${kind}`, { query: period })
  }

  /* ------------------------------------------------------------------ */
  /* Graphiques                                                           */
  /* ------------------------------------------------------------------ */

  /**
   * Soldes des comptes (actifs et passifs) par période (`/chart/account/overview`).
   */
  async accountBalanceHistory(params: {
    start: string
    end: string
    period?: '1D' | '1W' | '1M' | '3M' | '6M' | '1Y'
  }): Promise<ChartDataSet[]> {
    return this.request<ChartDataSet[]>('GET', '/chart/account/overview', {
      query: {
        start: params.start,
        end: params.end,
        period: params.period ?? '1M',
        preselected: 'all',
      },
    })
  }

  /* ------------------------------------------------------------------ */
  /* Webhooks                                                             */
  /* ------------------------------------------------------------------ */

  async listWebhooks() {
    return this.paginate<Webhook>('/webhooks')
  }

  async createWebhook(body: Record<string, unknown>): Promise<Resource<Webhook>> {
    const res = await this.request<SingleResponse<Webhook>>('POST', '/webhooks', { body })
    return res.data
  }

  async getWebhook(id: string): Promise<Resource<Webhook>> {
    const res = await this.request<SingleResponse<Webhook>>('GET', `/webhooks/${id}`)
    return res.data
  }

  /**
   * Vérifie que l'API répond (health check). Sans retry ni événement de
   * disponibilité : seuls les traitements réels signalent une panne.
   */
  async ping(): Promise<void> {
    await this.request('GET', '/about', { retry: false, track: false })
  }

  /* ------------------------------------------------------------------ */
  /* Bas niveau                                                           */
  /* ------------------------------------------------------------------ */

  /**
   * Suit la pagination Firefly (`meta.pagination.total_pages`).
   */
  async paginate<T>(path: string, query: Query = {}): Promise<Resource<T>[]> {
    const items: Resource<T>[] = []
    let page = 1
    let totalPages = 1
    do {
      const res = await this.request<ListResponse<T>>('GET', path, {
        query: { ...query, page, limit: PAGE_SIZE },
      })
      items.push(...res.data)
      totalPages = res.meta?.pagination?.total_pages ?? 1
      page++
    } while (page <= totalPages)
    return items
  }

  async request<T = unknown>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    options: {
      query?: Query
      body?: unknown
      retry?: boolean
      track?: boolean
      /** POST sans effet s'il est rejoué (ex. appliquer une règle). */
      idempotent?: boolean
      timeoutMs?: number
    } = {}
  ): Promise<T> {
    const url = this.buildUrl(path, options.query)
    const attempts = options.retry === false ? 1 : this.#maxAttempts
    // Un POST (création) n'est rejoué que si Firefly ne l'a sûrement pas
    // traité : sinon on risquerait une règle, un webhook ou une dépense en double.
    const replayable = method !== 'POST' || options.idempotent === true
    let lastReason = 'inconnue'
    let safeToRetry = true

    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const response = await fetch(url, {
          method,
          headers: {
            'Authorization': `Bearer ${this.config.token.release()}`,
            'Accept': 'application/vnd.api+json, application/json',
            'Content-Type': 'application/json',
          },
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          signal: AbortSignal.timeout(options.timeoutMs ?? this.#timeoutMs),
        })

        if (response.ok) {
          if (options.track !== false) this.markAvailable()
          if (response.status === 204) return undefined as T
          const text = await response.text()
          return (text ? JSON.parse(text) : undefined) as T
        }

        const details = await response.text().catch(() => '')
        if (!RETRYABLE_STATUS.has(response.status)) {
          // L'API a répondu : elle est joignable, l'erreur vient de la requête.
          if (options.track !== false) this.markAvailable()
          throw new FireflyApiError(response.status, path, details.slice(0, 500))
        }
        lastReason = `HTTP ${response.status}`
        safeToRetry = replayable || NOT_PROCESSED_STATUS.has(response.status)
      } catch (error) {
        if (error instanceof FireflyApiError) throw error
        lastReason = error instanceof Error ? error.message : String(error)
        safeToRetry = replayable || NOT_SENT_CODES.has(networkCode(error) ?? '')
      }

      this.config.logger.warn({ path, attempt, reason: lastReason }, 'appel Firefly en échec')
      if (!safeToRetry) {
        lastReason = `${lastReason} (résultat incertain, requête non rejouée)`
        break
      }
      if (attempt < attempts) await sleep(this.#baseDelayMs * 2 ** (attempt - 1))
    }

    const error = new FireflyUnavailableError(path, lastReason)
    if (options.track !== false) this.markUnavailable(error)
    throw error
  }

  private buildUrl(path: string, query: Query = {}): string {
    const url = new URL(`${this.config.baseUrl.replace(/\/$/, '')}/api/v1${path}`)
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue
      if (Array.isArray(value)) {
        for (const item of value) url.searchParams.append(`${key}[]`, item)
      } else {
        url.searchParams.set(key, String(value))
      }
    }
    return url.toString()
  }

  /**
   * Le premier succès du process émet aussi `recovered` : si un autre process
   * (ex. un `docker exec` terminé) avait marqué Firefly en panne, l'état
   * partagé repasse à `up` (sans effet s'il l'était déjà).
   */
  private markAvailable() {
    if (this.#available !== true) {
      this.#available = true
      this.emit('recovered')
    }
  }

  private markUnavailable(error: FireflyUnavailableError) {
    if (this.#available !== false) {
      this.#available = false
      this.emit('unavailable', error)
    }
  }
}

/**
 * Aplatit des groupes en journaux, chacun portant l'ID de son groupe.
 */
export function flattenGroups(groups: Resource<TransactionGroup>[]): Transaction[] {
  return groups.flatMap((group) =>
    group.attributes.transactions.map((split) => ({
      ...split,
      transaction_journal_id: String(split.transaction_journal_id),
      group_id: group.id,
      group_created_at: group.attributes.created_at ?? null,
    }))
  )
}

/**
 * Code système d'une erreur `fetch` (undici la place dans `cause`).
 */
function networkCode(error: unknown): string | undefined {
  const cause = error instanceof Error ? (error.cause as { code?: string } | undefined) : undefined
  return cause?.code
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
