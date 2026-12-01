import app from '@adonisjs/core/services/app'
import AiSuggestions from '#features/ai_suggestions'
import { ruleModal } from '#discord/interactions/rules'
import { customId, type ComponentHandler } from '#discord/types'
import { Colors } from '#types/messages'
import { translator } from '#lib/i18n'

/**
 * U4 — suggestions IA sur les alertes F1.
 */
export const handlers: ComponentHandler[] = [
  {
    // Appel à l'IA (quelques secondes) : réponse éphémère différée.
    prefix: 'suggest',
    kind: 'button',
    defer: 'reply',
    async handle(ctx) {
      const suggestions = await app.container.make(AiSuggestions)
      return suggestions.suggest(ctx.args[0])
    },
  },
  {
    prefix: 'sapply',
    kind: 'button',
    defer: 'reply',
    async handle(ctx) {
      const suggestions = await app.container.make(AiSuggestions)
      return suggestions.apply(ctx.args[0], ctx.user)
    },
  },
  {
    // Modal de règle habituel (`rulem`), pré-rempli avec la suggestion.
    prefix: 'srule',
    kind: 'button',
    defer: 'none',
    async handle(ctx) {
      const journalId = ctx.args[0]
      const tr = await translator()
      const suggestion = await AiSuggestions.stored(journalId)
      if (!suggestion) {
        return {
          type: 'reply',
          ephemeral: true,
          message: {
            embeds: [{ description: tr.t('ai.suggestions.expired'), color: Colors.neutral }],
          },
        }
      }
      return {
        type: 'modal',
        modal: await ruleModal(
          customId('rulem', journalId),
          {
            keyword: suggestion.keyword,
            name: suggestion.merchantName,
            budget: suggestion.budget,
            category: suggestion.category,
          },
          tr
        ),
      }
    },
  },
]
