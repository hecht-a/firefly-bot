import app from '@adonisjs/core/services/app'
import Triage from '#features/triage'
import { Notifier } from '#discord/notifier'
import type { ComponentHandler, SlashCommand } from '#discord/types'
import { Colors } from '#types/messages'

export const commands: SlashCommand[] = [
  {
    name: 'trier',
    description: 'Lance le tri hebdomadaire maintenant',
    ephemeral: true,
    async handle() {
      const triage = await app.container.make(Triage)
      const notifier = await app.container.make(Notifier)
      const sent = await notifier.send(await triage.build())
      return {
        type: 'reply',
        message: {
          embeds: [
            { description: `🧹 Tri posté dans <#${sent.channelId}>.`, color: Colors.success },
          ],
        },
      }
    },
  },
]

// Les boutons « Créer la règle » du tri sont gérés dans #discord/interactions/rules.
export const handlers: ComponentHandler[] = []
