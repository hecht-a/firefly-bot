import { inject } from '@adonisjs/core'
import { piggyBankUrl } from '#config/bot'
import { isValidIsoDate } from '#lib/transaction_search'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog, type NamedRef } from '#services/firefly_catalog'
import { SettingsService } from '#services/settings_service'
import type { Translator } from '#lib/i18n'
import { today } from '#lib/period'
import {
  asObject,
  checkLimitAmount,
  checkName,
  optionalText,
  sameName,
} from '#features/proposals/checks'
import {
  ProposalInvalidError,
  type ProposalOutcome,
  type ProposalPreview,
  type ProposalType,
} from '#features/proposals/types'

/*
 * A7 — créer une tirelire sur un compte d'épargne réglé (`/config
 * savings-accounts`, le premier par défaut), sans versement initial.
 */

/** Date cible : dans le futur, à 10 ans au plus. */
export const PIGGY_BANK_MAX_YEARS = 10

export interface PiggyBankPayload {
  name: string
  targetAmount: number
  targetDate: string | null
  account: NamedRef
}

/** `AAAA-MM-JJ` + `years` ans (29 février → 1er mars). */
function addYears(date: string, years: number): string {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCFullYear(d.getUTCFullYear() + years)
  return d.toISOString().slice(0, 10)
}

export function checkTargetDate(value: string | undefined, now: Date = new Date()): string | null {
  if (value === undefined) return null
  if (!isValidIsoDate(value)) throw new ProposalInvalidError('proposals.piggy_bank.invalid.date')
  const current = today(now)
  if (value <= current || value > addYears(current, PIGGY_BANK_MAX_YEARS)) {
    throw new ProposalInvalidError('proposals.piggy_bank.invalid.dateRange', {
      years: PIGGY_BANK_MAX_YEARS,
    })
  }
  return value
}

@inject()
export default class PiggyBankProposal implements ProposalType<PiggyBankPayload> {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly catalog: FireflyCatalog,
    private readonly settings: SettingsService
  ) {}

  async validate(raw: unknown): Promise<PiggyBankPayload> {
    const input = asObject(raw)
    const name = checkName(input.name)
    const targetAmount = checkLimitAmount(input.target_amount)
    const targetDate = checkTargetDate(optionalText(input, 'target_date'))
    const account = await this.savingsAccount(optionalText(input, 'account'))
    await this.ensureNew(name)
    return { name, targetAmount, targetDate, account }
  }

  async revalidate(payload: PiggyBankPayload): Promise<PiggyBankPayload> {
    checkName(payload.name)
    checkLimitAmount(payload.targetAmount)
    checkTargetDate(payload.targetDate ?? undefined)
    await this.catalog.invalidate()
    const account = await this.savingsAccount(payload.account.name)
    if (account.id !== payload.account.id) {
      throw new ProposalInvalidError('proposals.piggy_bank.invalid.accountChanged', {
        account: payload.account.name,
      })
    }
    await this.ensureNew(payload.name)
    return payload
  }

  preview(p: PiggyBankPayload, tr: Translator): ProposalPreview {
    return {
      title: tr.t('proposals.piggy_bank.title', { name: p.name }),
      fields: [
        {
          name: tr.t('proposals.piggy_bank.target'),
          value: tr.money(p.targetAmount),
          inline: true,
        },
        {
          name: tr.t('proposals.piggy_bank.date'),
          value: p.targetDate ? tr.date(p.targetDate) : tr.t('proposals.none'),
          inline: true,
        },
        { name: tr.t('proposals.piggy_bank.account'), value: p.account.name, inline: true },
      ],
    }
  }

  summary(p: PiggyBankPayload, tr: Translator): string {
    return tr.t('proposals.piggy_bank.summary', {
      name: p.name,
      amount: tr.money(p.targetAmount),
      account: p.account.name,
    })
  }

  async apply(p: PiggyBankPayload, tr: Translator): Promise<ProposalOutcome> {
    const piggyBank = await this.firefly.createPiggyBank({
      name: p.name,
      accounts: [{ id: p.account.id, account_id: p.account.id, current_amount: '0' }],
      target_amount: p.targetAmount.toFixed(2),
      start_date: today(),
      target_date: p.targetDate,
    })
    return {
      summary: this.summary(p, tr),
      url: piggyBankUrl(piggyBank.id),
      data: { piggyBankId: piggyBank.id },
    }
  }

  /**
   * Compte demandé parmi les comptes d'épargne réglés (casse ignorée), sinon
   * le premier ; il doit exister parmi les comptes d'actif Firefly.
   */
  private async savingsAccount(wanted: string | undefined): Promise<NamedRef> {
    const savings = await this.settings.get('savingsAccounts')
    if (!savings.length) throw new ProposalInvalidError('proposals.piggy_bank.invalid.noSavings')
    const name = wanted ? savings.find((s) => sameName(s, wanted)) : savings[0]
    if (!name) {
      throw new ProposalInvalidError('proposals.piggy_bank.invalid.account', {
        account: wanted,
        names: savings.join(', '),
      })
    }
    const account = (await this.catalog.assetAccounts()).find((a) => sameName(a.name, name))
    if (!account) {
      throw new ProposalInvalidError('expense.errors.accountNotFound', { account: name })
    }
    return account
  }

  /** Aucune tirelire du même nom (casse ignorée). */
  private async ensureNew(name: string): Promise<void> {
    const existing = (await this.firefly.listPiggyBanks()).find((p) =>
      sameName(p.attributes.name, name)
    )
    if (existing) {
      throw new ProposalInvalidError('proposals.piggy_bank.invalid.exists', {
        name: existing.attributes.name,
      })
    }
  }
}
