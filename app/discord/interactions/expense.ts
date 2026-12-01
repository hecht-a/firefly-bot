import app from '@adonisjs/core/services/app'
import { transactionUrl } from '#config/bot'
import { SettingsService } from '#services/settings_service'
import { FireflyApiError, FireflyClient } from '#services/firefly_client'
import { FireflyCatalog, type NamedRef } from '#services/firefly_catalog'
import { formatEuro } from '#lib/format'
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
    description: 'Crée un retrait manuel depuis le compte courant (paiement en espèces)',
    options: [
      {
        name: 'montant',
        description: 'Montant en euros',
        type: 'number',
        required: true,
        minValue: 0.01,
      },
      {
        name: 'description',
        description: 'Commerçant ou description',
        type: 'string',
        required: true,
        maxLength: 255,
      },
      { name: 'budget', description: 'Budget à affecter', type: 'string', autocomplete: true },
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
      const amount = Number(options.montant)
      const description = String(options.description ?? '').trim()
      if (!Number.isFinite(amount) || amount <= 0) return warning('Le montant doit être positif.')
      if (!description) return warning('La description est obligatoire.')

      const catalog = await app.container.make(FireflyCatalog)
      const firefly = await app.container.make(FireflyClient)

      const settings = await app.container.make(SettingsService)
      const checkingAccount = await settings.get('checkingAccount')
      if (!checkingAccount) {
        return warning('Aucun compte courant configuré : utilise /config compte-courant.')
      }
      const account = (await catalog.assetAccounts()).find((a) => a.name === checkingAccount)
      if (!account) {
        return warning(
          `Compte « ${checkingAccount} » introuvable dans Firefly : vérifie /config compte-courant.`
        )
      }

      let budget: NamedRef | null = null
      if (typeof options.budget === 'string' && options.budget.trim()) {
        budget = await resolveBudget(catalog, options.budget.trim())
        if (!budget) return warning(`Budget « ${options.budget} » introuvable.`)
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
                title: `✅ Dépense créée : ${formatEuro(amount)}`,
                url: transactionUrl(transaction.group_id),
                description: description,
                color: Colors.success,
                fields: [
                  { name: 'Compte', value: account.name, inline: true },
                  {
                    name: 'Budget',
                    value: transaction.budget_name ?? budget?.name ?? 'Aucun',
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
          return warning(
            'Cette dépense existe déjà dans Firefly (doublon détecté), rien n’a été créé.'
          )
        }
        throw error
      }
    },
  },
]

export const handlers: ComponentHandler[] = []
