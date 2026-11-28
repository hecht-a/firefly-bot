import app from '@adonisjs/core/services/app'
import Overview from '#features/overview'
import type { SlashCommand } from '#discord/types'

export const commands: SlashCommand[] = [
  {
    name: 'solde',
    description: 'Solde de chaque compte et patrimoine net',
    async handle() {
      const overview = await app.container.make(Overview)
      return { type: 'reply', message: await overview.balances() }
    },
  },
  {
    name: 'budgets',
    description: 'État des budgets du mois en cours',
    async handle() {
      const overview = await app.container.make(Overview)
      return { type: 'reply', message: await overview.budgets() }
    },
  },
]
