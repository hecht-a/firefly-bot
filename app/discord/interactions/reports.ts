import app from '@adonisjs/core/services/app'
import MonthlyReport from '#features/monthly_report'
import { currentMonth, isValidMonth } from '#lib/period'
import { Colors } from '#types/messages'
import type { ComponentHandler, SlashCommand } from '#discord/types'

export const commands: SlashCommand[] = [
  {
    name: 'rapport',
    description: 'Rapport mensuel (revenus, dépenses, épargne, budgets)',
    options: [
      {
        name: 'mois',
        description: 'Mois au format AAAA-MM (défaut : mois en cours)',
        type: 'string',
        maxLength: 7,
      },
    ],
    async handle({ options }) {
      const month =
        typeof options.mois === 'string' && options.mois ? options.mois.trim() : currentMonth()
      if (!isValidMonth(month)) {
        return {
          type: 'reply',
          ephemeral: true,
          message: {
            embeds: [
              {
                description: '⚠️ Mois attendu au format `AAAA-MM`, par exemple `2026-10`.',
                color: Colors.warning,
              },
            ],
          },
        }
      }
      const report = await app.container.make(MonthlyReport)
      // Le rapport répond dans l'interaction : le salon cible est ignoré.
      const { embeds, components, content, files } = await report.build(month)
      return { type: 'reply', message: { embeds, components, content, files } }
    },
  },
]

export const handlers: ComponentHandler[] = []
