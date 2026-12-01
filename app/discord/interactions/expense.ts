import app from '@adonisjs/core/services/app'
import { transactionUrl } from '#config/bot'
import { SettingsService } from '#services/settings_service'
import { FireflyApiError, FireflyClient } from '#services/firefly_client'
import { FireflyCatalog, type NamedRef } from '#services/firefly_catalog'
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

function isDuplicateError(error: unknown): boolean {
  return (
    error instanceof FireflyApiError && error.status === 422 && /duplicate/i.test(error.details)
  )
}

export const commands: SlashCommand[] = [
  {
    name: 'depense',
    options: [
      {
        name: 'montant',
        type: 'number',
        required: true,
        minValue: 0.01,
      },
      {
        name: 'description',
        type: 'string',
        required: true,
        maxLength: 255,
      },
      { name: 'budget', type: 'string', autocomplete: true },
    ],

    async autocomplete(option, value) {
      if (option !== 'budget') return []
      const catalog = await app.container.make(FireflyCatalog)
      const search = value.trim().toLowerCase()
      return (await catalog.activeBudgets())
        .filter((b) => b.name.toLowerCase().includes(search))
        .map((b) => ({ name: b.name, value: b.id }))
    },

    async handle({ options }) {
      const tr = await translator()
      const amount = Number(options.montant)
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
