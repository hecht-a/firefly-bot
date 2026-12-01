import app from '@adonisjs/core/services/app'
import Proposals from '#features/proposals/proposals'
import type { ComponentHandler } from '#discord/types'

/**
 * Boutons des cartes de proposition IA : `prop:apply:<id>` / `prop:cancel:<id>`.
 * Réservés au rôle autorisé et aux admins ; la carte d'origine est éditée.
 */
export const handlers: ComponentHandler[] = [
  {
    prefix: 'prop',
    kind: 'button',
    defer: 'update',
    access: 'actor',
    async handle(ctx) {
      const [action, rawId] = ctx.args
      const id = Number(rawId)
      if (!Number.isInteger(id) || id <= 0) return { type: 'none' }
      const proposals = await app.container.make(Proposals)
      if (action === 'apply') return proposals.apply(id, ctx.user, ctx.message)
      if (action === 'cancel') return proposals.cancel(id, ctx.user, ctx.message)
      return { type: 'none' }
    },
  },
]
