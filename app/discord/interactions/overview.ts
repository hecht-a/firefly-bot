import app from '@adonisjs/core/services/app'
import Overview from '#features/overview'
import type { SlashCommand } from '#discord/types'

export const commands: SlashCommand[] = [
  {
    name: 'balance',
    async handle() {
      const overview = await app.container.make(Overview)
      return { type: 'reply', message: await overview.balances() }
    },
  },
  {
    name: 'budgets',
    async handle() {
      const overview = await app.container.make(Overview)
      return { type: 'reply', message: await overview.budgets() }
    },
  },
]
