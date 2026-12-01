import app from '@adonisjs/core/services/app'
import MonthlyReport from '#features/monthly_report'
import { currentMonth, isValidMonth } from '#lib/period'
import { Colors } from '#types/messages'
import { translator } from '#lib/i18n'
import type { ComponentHandler, SlashCommand } from '#discord/types'

export const commands: SlashCommand[] = [
  {
    name: 'report',
    options: [
      {
        name: 'month',
        type: 'string',
        maxLength: 7,
      },
    ],
    async handle({ options }) {
      const month =
        typeof options.month === 'string' && options.month ? options.month.trim() : currentMonth()
      if (!isValidMonth(month)) {
        return {
          type: 'reply',
          ephemeral: true,
          message: {
            embeds: [
              {
                description: (await translator()).t('report.invalidMonth'),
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
