import app from '@adonisjs/core/services/app'
import { transactionUrl } from '#config/bot'
import { SettingsService } from '#services/settings_service'
import { FireflyApiError, FireflyClient } from '#services/firefly_client'
import { FireflyCatalog, type NamedRef } from '#services/firefly_catalog'
import ExpenseFromText, { EXPENSE_TEXT_MAX_LENGTH } from '#features/expense_text'
import { translator } from '#lib/i18n'
import { today } from '#lib/period'
import { Colors, type InteractionResult } from '#types/messages'
import type { ComponentHandler, SlashCommand } from '#discord/types'

function warning(text: string): InteractionResult {
  return {
    type: 'reply',
    ephemeral: true,
    message: { embeds: [{ description: `⚠️ ${text}`, color: Colors.warning }] },
  }
}

/**
 * Budget saisi : ID (choix de l'autocomplétion) ou nom tapé à la main.
 */
async function resolveBudget(catalog: FireflyCatalog, value: string): Promise<NamedRef | null> {
  if (/^\d+$/.test(value)) {
    const byId = await catalog.budget(value)
    if (byId) return byId
  }
  return catalog.budgetByName(value)
}

/**
 * Mode texte libre (A2) : proposition validée par un clic, rien n'est créé ici.
 */
async function fromText(
  text: string,
  budgetOption: string | number | undefined,
  userId: string,
  channelId: string
): Promise<InteractionResult> {
  let budget: NamedRef | null = null
  if (typeof budgetOption === 'string' && budgetOption.trim()) {
    const catalog = await app.container.make(FireflyCatalog)
    budget = await resolveBudget(catalog, budgetOption.trim())
    if (!budget) {
      const tr = await translator()
      return warning(tr.t('expense.errors.budgetNotFound', { budget: budgetOption }))
    }
  }
  const expenses = await app.container.make(ExpenseFromText)
  return expenses.propose({ text, budget, userId, channelId })
}

function isDuplicateError(error: unknown): boolean {
  return (
    error instanceof FireflyApiError && error.status === 422 && /duplicate/i.test(error.details)
  )
}

export const commands: SlashCommand[] = [
  {
    name: 'expense',
    options: [
      // Mode classique : `amount` + `description` ; mode IA : `text` seul
      // (les deux autres sont alors ignorées, `budget` s'impose s'il est fourni).
      {
        name: 'amount',
        type: 'number',
        minValue: 0.01,
      },
      {
        name: 'description',
        type: 'string',
        maxLength: 255,
      },
      { name: 'budget', type: 'string', autocomplete: true },
      { name: 'text', type: 'string', maxLength: EXPENSE_TEXT_MAX_LENGTH },
    ],

    async autocomplete(option, value) {
      if (option !== 'budget') return []
      const catalog = await app.container.make(FireflyCatalog)
      const search = value.trim().toLowerCase()
      return (await catalog.activeBudgets())
        .filter((b) => b.name.toLowerCase().includes(search))
        .map((b) => ({ name: b.name, value: b.id }))
    },

    async handle({ options, user, channel }) {
      const tr = await translator()
      const text = typeof options.text === 'string' ? options.text.trim() : ''
      if (text) return fromText(text, options.budget, user.id, channel?.id ?? '')
      if (options.amount === undefined || options.description === undefined) {
        return warning(tr.t('expense.errors.missingFields'))
      }
      const amount = Number(options.amount)
      const description = String(options.description ?? '').trim()
      if (!Number.isFinite(amount) || amount <= 0) return warning(tr.t('expense.errors.amount'))
      if (!description) return warning(tr.t('expense.errors.description'))

      const catalog = await app.container.make(FireflyCatalog)
      const firefly = await app.container.make(FireflyClient)

      const settings = await app.container.make(SettingsService)
      const checkingAccount = await settings.get('checkingAccount')
      if (!checkingAccount) {
        return warning(tr.t('expense.errors.noCheckingAccount'))
      }
      const account = (await catalog.assetAccounts()).find((a) => a.name === checkingAccount)
      if (!account) {
        return warning(tr.t('expense.errors.accountNotFound', { account: checkingAccount }))
      }

      let budget: NamedRef | null = null
      if (typeof options.budget === 'string' && options.budget.trim()) {
        budget = await resolveBudget(catalog, options.budget.trim())
        if (!budget)
          return warning(tr.t('expense.errors.budgetNotFound', { budget: options.budget }))
      }

      try {
        const transaction = await firefly.storeWithdrawal({
          type: 'withdrawal',
          date: today(),
          amount: amount.toFixed(2),
          description,
          source_id: account.id,
          destination_name: description,
          budget_id: budget?.id,
        })
        return {
          type: 'reply',
          message: {
            embeds: [
              {
                title: tr.t('expense.created.title', { amount: tr.money(amount) }),
                url: transactionUrl(transaction.group_id),
                description: description,
                color: Colors.success,
                fields: [
                  { name: tr.t('expense.created.account'), value: account.name, inline: true },
                  {
                    name: tr.t('expense.created.budget'),
                    value:
                      transaction.budget_name ?? budget?.name ?? tr.t('expense.created.noBudget'),
                    inline: true,
                  },
                ],
                timestamp: new Date().toISOString(),
              },
            ],
          },
        }
      } catch (error) {
        if (isDuplicateError(error)) {
          return warning(tr.t('expense.errors.duplicate'))
        }
        throw error
      }
    },
  },
]

export const handlers: ComponentHandler[] = []
