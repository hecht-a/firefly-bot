import { inject } from '@adonisjs/core'
import logger from '@adonisjs/core/services/logger'
import Goal, { GOAL_TYPES, type GoalTargetKind, type GoalType } from '#models/goal'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { SettingsService } from '#services/settings_service'
import { computeSavings } from '#features/monthly_report'
import { progressBar } from '#lib/format'
import type { Translator } from '#lib/i18n'
import { monthPeriod, today, type Period } from '#lib/period'
import type { Transaction } from '#types/firefly'

/*
 * Objectifs déclarés (`/goal`) et leur avancement, calculé localement à
 * partir de Firefly, sans IA. Textes : `goals.*` dans resources/lang.
 */

/** Au-delà, `/goal list` et le contexte envoyé à l'IA deviennent trop longs. */
export const MAX_GOALS = 20

/** Options de `/goal add` acceptées par type (les autres sont refusées). */
const ALLOWED_OPTIONS: Record<GoalType, readonly GoalOption[]> = {
  savings: ['amount', 'account'],
  project: ['amount', 'account', 'due-date'],
  reduce: ['amount', 'budget', 'category'],
  free: [],
}

type GoalOption = 'amount' | 'account' | 'budget' | 'category' | 'due-date'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/* ------------------------------------------------------------------ */
/* Saisie                                                               */
/* ------------------------------------------------------------------ */

export type GoalErrorCode =
  | 'invalidType'
  | 'labelRequired'
  | 'amountRequired'
  | 'dueDateRequired'
  | 'dueDateInvalid'
  | 'dueDatePast'
  | 'targetRequired'
  | 'targetConflict'
  | 'notApplicable'
  | 'accountNotFound'
  | 'budgetNotFound'
  | 'categoryNotFound'
  | 'tooMany'
  | 'notFound'

/**
 * Saisie refusée ; message traduit `goals.errors.<code>`.
 */
export class GoalError extends Error {
  constructor(
    readonly code: GoalErrorCode,
    readonly params: Record<string, string | number> = {}
  ) {
    super(`objectif refusé (${code})`)
    this.name = 'GoalError'
  }
}

export interface GoalInput {
  type: string
  label: string
  amount?: number
  account?: string
  budget?: string
  category?: string
  dueDate?: string
}

export interface GoalDraft {
  type: GoalType
  label: string
  amount: number | null
  target: string | null
  targetKind: GoalTargetKind | null
  dueDate: string | null
}

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false
  const date = new Date(`${value}T12:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function providedOptions(input: GoalInput): GoalOption[] {
  const present: [GoalOption, unknown][] = [
    ['amount', input.amount],
    ['account', input.account],
    ['budget', input.budget],
    ['category', input.category],
    ['due-date', input.dueDate],
  ]
  return present.filter(([, value]) => value !== undefined && value !== '').map(([name]) => name)
}

function draftTarget(input: GoalInput): Pick<GoalDraft, 'target' | 'targetKind'> {
  if (input.account) return { target: input.account, targetKind: 'account' }
  if (input.budget) return { target: input.budget, targetKind: 'budget' }
  if (input.category) return { target: input.category, targetKind: 'category' }
  return { target: null, targetKind: null }
}

/**
 * Cohérence d'un objectif selon son type (fonction pure). Les noms de
 * compte, budget ou catégorie ne sont pas encore vérifiés dans Firefly.
 * Lève GoalError.
 */
export function validateGoalInput(input: GoalInput, now: string = today()): GoalDraft {
  const type = input.type as GoalType
  if (!GOAL_TYPES.includes(type)) throw new GoalError('invalidType')
  const label = input.label.trim()
  if (!label) throw new GoalError('labelRequired')

  const extra = providedOptions(input).find((o) => !ALLOWED_OPTIONS[type].includes(o))
  if (extra) throw new GoalError('notApplicable', { option: extra, type })

  if (type === 'free') {
    return { type, label, amount: null, target: null, targetKind: null, dueDate: null }
  }
  const amount = input.amount
  if (amount === undefined || !Number.isFinite(amount) || amount <= 0)
    throw new GoalError('amountRequired')

  let dueDate: string | null = null
  if (type === 'project') {
    if (!input.dueDate) throw new GoalError('dueDateRequired')
    if (!isValidIsoDate(input.dueDate)) throw new GoalError('dueDateInvalid')
    if (input.dueDate <= now) throw new GoalError('dueDatePast')
    dueDate = input.dueDate
  }
  if (type === 'reduce') {
    if (input.budget && input.category) throw new GoalError('targetConflict')
    if (!input.budget && !input.category) throw new GoalError('targetRequired')
  }
  return { type, label, amount, ...draftTarget(input), dueDate }
}

/* ------------------------------------------------------------------ */
/* Avancement (fonctions pures)                                         */
/* ------------------------------------------------------------------ */

export type UnavailableReason = 'target' | 'noSavingsAccounts' | 'firefly'

export type GoalProgress =
  | { type: 'savings'; saved: number; target: number; ratio: number }
  | {
      type: 'project'
      amount: number
      dueDate: string
      /** Solde du compte lié, `null` sans compte. */
      balance: number | null
      ratio: number | null
      /** Mois restants avant l'échéance (au moins 1), 0 si dépassée. */
      monthsLeft: number
      /** Montant à mettre de côté chaque mois pour tenir l'échéance. */
      monthlyNeeded: number
      reached: boolean
      overdue: boolean
    }
  | {
      type: 'reduce'
      spent: number
      cap: number
      ratio: number
      /** Dépense de fin de mois au rythme actuel. */
      projected: number
      over: boolean
      projectedOver: boolean
    }
  | { type: 'free' }
  | { type: 'unavailable'; reason: UnavailableReason }

export interface GoalStatus {
  goal: Goal
  progress: GoalProgress
}

const ratioOf = (value: number, total: number) => (total > 0 ? value / total : 0)

export function savingsProgress(saved: number, target: number): GoalProgress {
  return { type: 'savings', saved, target, ratio: ratioOf(saved, target) }
}

/**
 * Mois restants entre le mois de `now` et celui de l'échéance : 1 si
 * l'échéance tombe ce mois-ci, 0 si elle est passée.
 */
export function monthsUntil(now: string, dueDate: string): number {
  if (dueDate < now) return 0
  const months = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7))
  return Math.max(1, months(dueDate) - months(now))
}

/**
 * Projet daté : avancement si un compte est lié (solde / montant), et
 * rythme nécessaire = reste à épargner / mois restants.
 */
export function projectProgress(
  amount: number,
  balance: number | null,
  dueDate: string,
  now: string
): GoalProgress {
  const remaining = Math.max(0, amount - (balance ?? 0))
  const monthsLeft = monthsUntil(now, dueDate)
  return {
    type: 'project',
    amount,
    dueDate,
    balance,
    ratio: balance === null ? null : ratioOf(balance, amount),
    monthsLeft,
    monthlyNeeded: monthsLeft > 0 ? remaining / monthsLeft : remaining,
    reached: balance !== null && remaining === 0,
    overdue: monthsLeft === 0 && remaining > 0,
  }
}

/**
 * Plafond mensuel : dépensé à date, et projection en fin de mois au rythme
 * des jours déjà écoulés.
 */
export function reduceProgress(spent: number, cap: number, now: string): GoalProgress {
  const day = Number(now.slice(8, 10))
  const { end } = monthPeriod(now.slice(0, 7))
  const daysInMonth = Number(end.slice(8, 10))
  const projected = day > 0 ? (spent / day) * daysInMonth : spent
  return {
    type: 'reduce',
    spent,
    cap,
    ratio: ratioOf(spent, cap),
    projected,
    over: spent > cap,
    projectedOver: projected > cap,
  }
}

const amountOf = (t: Transaction) => Math.abs(Number.parseFloat(t.amount) || 0)

/**
 * Épargne nette vers un compte : transferts entrants moins sortants.
 */
export function accountNetTransfers(accountId: string, transfers: Transaction[]): number {
  return transfers.reduce((net, t) => {
    if (String(t.destination_id) === accountId) return net + amountOf(t)
    if (String(t.source_id) === accountId) return net - amountOf(t)
    return net
  }, 0)
}

/**
 * Dépenses (retraits) affectées à un budget ou à une catégorie, par nom
 * (insensible à la casse).
 */
export function spentOn(
  withdrawals: Transaction[],
  kind: 'budget' | 'category',
  name: string
): number {
  const wanted = name.toLowerCase()
  return withdrawals
    .filter((t) => t.type === 'withdrawal')
    .filter((t) => (kind === 'budget' ? t.budget_name : t.category_name)?.toLowerCase() === wanted)
    .reduce((sum, t) => sum + amountOf(t), 0)
}

/* ------------------------------------------------------------------ */
/* Affichage (fonctions pures)                                          */
/* ------------------------------------------------------------------ */

function targetText(goal: Goal, tr: Translator): string | null {
  if (goal.target && goal.targetKind) {
    return tr.t(`goals.target.${goal.targetKind}`, { name: goal.target })
  }
  return goal.type === 'savings' ? tr.t('goals.target.savingsAccounts') : null
}

/**
 * Avancement en une ligne (montants dans la devise du bot).
 */
export function progressText(progress: GoalProgress, tr: Translator): string {
  switch (progress.type) {
    case 'savings':
      return tr.t('goals.progress.savings', {
        saved: tr.money(progress.saved),
        target: tr.money(progress.target),
        percent: tr.percent(progress.ratio),
      })
    case 'project': {
      const data = {
        amount: tr.money(progress.amount),
        balance: tr.money(progress.balance ?? 0),
        percent: tr.percent(progress.ratio ?? 0),
        monthly: tr.money(progress.monthlyNeeded),
        remaining: tr.money(progress.amount - (progress.balance ?? 0)),
        date: tr.date(`${progress.dueDate}T12:00:00Z`),
      }
      if (progress.reached) return tr.t('goals.progress.projectReached', data)
      if (progress.overdue) return tr.t('goals.progress.projectOverdue', data)
      return progress.balance === null
        ? tr.t('goals.progress.project', data)
        : tr.t('goals.progress.projectAccount', data)
    }
    case 'reduce': {
      const data = {
        spent: tr.money(progress.spent),
        cap: tr.money(progress.cap),
        percent: tr.percent(progress.ratio),
        projected: tr.money(progress.projected),
        excess: tr.money(progress.spent - progress.cap),
      }
      if (progress.over) return tr.t('goals.progress.reduceOver', data)
      return tr.t(
        progress.projectedOver ? 'goals.progress.reduceAtRisk' : 'goals.progress.reduce',
        data
      )
    }
    case 'free':
      return tr.t('goals.progress.free')
    case 'unavailable':
      return tr.t(`goals.progress.unavailable.${progress.reason}`)
  }
}

function icon(progress: GoalProgress): string {
  switch (progress.type) {
    case 'savings':
      return progress.ratio >= 1 ? '🟢' : '🟠'
    case 'project':
      return progress.reached ? '🟢' : progress.overdue ? '🔴' : '🎯'
    case 'reduce':
      return progress.over ? '🔴' : progress.projectedOver ? '🟠' : '🟢'
    case 'free':
      return '📝'
    case 'unavailable':
      return '⚪'
  }
}

function barRatio(progress: GoalProgress): number | null {
  if (progress.type === 'savings' || progress.type === 'reduce' || progress.type === 'project')
    return progress.ratio
  return null
}

/**
 * Bloc d'un objectif dans `/goal list` : titre, type et cible, barre et avancement.
 */
export function goalLines(status: GoalStatus, tr: Translator): string[] {
  const { goal, progress } = status
  const details = [tr.t(`goals.types.${goal.type}`), targetText(goal, tr)].filter(Boolean)
  const ratio = barRatio(progress)
  const bar = ratio === null ? '' : `\`${progressBar(ratio)}\` `
  return [
    `${icon(progress)} **#${goal.id} · ${goal.label}** — ${details.join(' · ')}`,
    `${bar}${progressText(progress, tr)}`,
  ]
}

/**
 * Résumé compact des objectifs et de leur avancement (contexte de l'IA).
 */
export function formatGoalsContext(statuses: GoalStatus[], tr: Translator, now = today()): string {
  if (!statuses.length) return tr.t('goals.context.empty')
  const lines = statuses.map(({ goal, progress }) => {
    const target = targetText(goal, tr)
    const head = `#${goal.id} [${tr.t(`goals.types.${goal.type}`)}] ${goal.label}`
    return `- ${target ? `${head} (${target})` : head} : ${progressText(progress, tr)}`
  })
  return [tr.t('goals.context.title', { date: tr.date(`${now}T12:00:00Z`) }), ...lines].join('\n')
}

/* ------------------------------------------------------------------ */
/* Service                                                              */
/* ------------------------------------------------------------------ */

interface AssetAccount {
  id: string
  name: string
  balance: number
}

/**
 * Données Firefly du mois, lues une seule fois pour tous les objectifs.
 */
class MonthData {
  #accounts?: Promise<AssetAccount[]>
  #withdrawals?: Promise<Transaction[]>
  #transfers = new Map<string, Promise<Transaction[]>>()

  constructor(
    private readonly firefly: FireflyClient,
    readonly period: Period
  ) {}

  accounts(): Promise<AssetAccount[]> {
    this.#accounts ??= this.firefly.listAccounts('asset').then((list) =>
      list.map((a) => ({
        id: a.id,
        name: a.attributes.name,
        balance: Number.parseFloat(a.attributes.current_balance) || 0,
      }))
    )
    return this.#accounts
  }

  async account(name: string): Promise<AssetAccount | null> {
    const wanted = name.toLowerCase()
    return (await this.accounts()).find((a) => a.name.toLowerCase() === wanted) ?? null
  }

  withdrawals(): Promise<Transaction[]> {
    this.#withdrawals ??= this.firefly.listTransactions({ type: 'withdrawal', ...this.period })
    return this.#withdrawals
  }

  transfers(accountId: string): Promise<Transaction[]> {
    let pending = this.#transfers.get(accountId)
    if (!pending) {
      pending = this.firefly.listAccountTransactions(accountId, {
        type: 'transfer',
        ...this.period,
      })
      this.#transfers.set(accountId, pending)
    }
    return pending
  }
}

@inject()
export default class Goals {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog,
    private readonly settings: SettingsService
  ) {}

  async list(): Promise<Goal[]> {
    return Goal.query().orderBy('id', 'asc')
  }

  /**
   * Valide, résout la cible dans Firefly (nom exact du compte, budget ou
   * catégorie) puis enregistre. Lève GoalError.
   */
  async add(input: GoalInput, userId: string): Promise<Goal> {
    const draft = validateGoalInput(input)
    const count = await Goal.query().count('* as total').first()
    if (Number(count?.$extras.total ?? 0) >= MAX_GOALS)
      throw new GoalError('tooMany', { max: MAX_GOALS })
    const resolved = draft.target ? await this.resolveTarget(draft) : null
    return Goal.create({ ...draft, target: resolved, createdBy: userId })
  }

  async remove(id: number): Promise<Goal> {
    const goal = Number.isInteger(id) ? await Goal.find(id) : null
    if (!goal) throw new GoalError('notFound', { id: String(id) })
    await goal.delete()
    return goal
  }

  /**
   * Avancement de chaque objectif sur le mois en cours (jusqu'à aujourd'hui).
   */
  async progress(goals?: Goal[], now: string = today()): Promise<GoalStatus[]> {
    const list = goals ?? (await this.list())
    const data = new MonthData(this.firefly, { start: `${now.slice(0, 7)}-01`, end: now })
    return Promise.all(
      list.map(async (goal) => {
        try {
          return { goal, progress: await this.compute(goal, data, now) }
        } catch (error) {
          logger.warn({ err: error, goal: goal.id }, 'avancement d’objectif illisible')
          return { goal, progress: { type: 'unavailable', reason: 'firefly' } as const }
        }
      })
    )
  }

  /**
   * Résumé texte des objectifs (bilan IA, /advice).
   */
  async goalsContext(tr: Translator): Promise<string> {
    const now = today()
    return formatGoalsContext(await this.progress(undefined, now), tr, now)
  }

  private async resolveTarget(draft: GoalDraft): Promise<string> {
    const name = draft.target!
    switch (draft.targetKind) {
      case 'account': {
        const wanted = name.toLowerCase()
        const found = (await this.catalog.assetAccounts()).find(
          (a) => a.name.toLowerCase() === wanted
        )
        if (!found) throw new GoalError('accountNotFound', { name })
        return found.name
      }
      case 'budget': {
        const found = await this.catalog.budgetByName(name)
        if (!found) throw new GoalError('budgetNotFound', { name })
        return found.name
      }
      default: {
        const found = await this.catalog.categoryByName(name)
        if (!found) throw new GoalError('categoryNotFound', { name })
        return found.name
      }
    }
  }

  private async compute(goal: Goal, data: MonthData, now: string): Promise<GoalProgress> {
    const amount = goal.amount ?? 0
    switch (goal.type) {
      case 'savings':
        return this.savings(goal, data)
      case 'project': {
        if (!goal.dueDate) return { type: 'free' }
        if (!goal.target) return projectProgress(amount, null, goal.dueDate, now)
        const account = await data.account(goal.target)
        if (!account) return { type: 'unavailable', reason: 'target' }
        return projectProgress(amount, account.balance, goal.dueDate, now)
      }
      case 'reduce': {
        const kind = goal.targetKind === 'category' ? 'category' : 'budget'
        if (!goal.target) return { type: 'unavailable', reason: 'target' }
        return reduceProgress(spentOn(await data.withdrawals(), kind, goal.target), amount, now)
      }
      default:
        return { type: 'free' }
    }
  }

  /**
   * Épargne du mois : vers le compte lié, sinon vers les comptes d'épargne
   * de `/config savings` (même calcul que le rapport mensuel).
   */
  private async savings(goal: Goal, data: MonthData): Promise<GoalProgress> {
    const target = goal.amount ?? 0
    if (goal.target) {
      const account = await data.account(goal.target)
      if (!account) return { type: 'unavailable', reason: 'target' }
      return savingsProgress(
        accountNetTransfers(account.id, await data.transfers(account.id)),
        target
      )
    }
    const names = await this.settings.get('savingsAccounts')
    if (!names.length) return { type: 'unavailable', reason: 'noSavingsAccounts' }
    const accounts = (await data.accounts()).filter((a) => names.includes(a.name))
    const transfers = new Map<string, Transaction[]>()
    for (const account of accounts) transfers.set(account.id, await data.transfers(account.id))
    return savingsProgress(computeSavings(names, accounts, transfers), target)
  }
}
