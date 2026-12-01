import type { ComponentHandler, SlashCommand } from '#discord/types'

/**
 * Liste des commandes slash et des gestionnaires de composants.
 *
 * Chaque fichier de `app/discord/interactions` exporte `commands` et/ou
 * `handlers` ; ajouter une fonctionnalité = ajouter une ligne ici.
 */
const modules = [
  () => import('#discord/interactions/overview'),
  () => import('#discord/interactions/transaction_alerts'),
  () => import('#discord/interactions/rules'),
  () => import('#discord/interactions/ai_suggestions'),
  () => import('#discord/interactions/triage'),
  () => import('#discord/interactions/reports'),
  () => import('#discord/interactions/expense'),
  () => import('#discord/interactions/manual_import'),
  () => import('#discord/interactions/config'),
  () => import('#discord/interactions/categories'),
  () => import('#discord/interactions/goals'),
]

export async function loadInteractions(): Promise<{
  commands: SlashCommand[]
  handlers: ComponentHandler[]
}> {
  const loaded = await Promise.all(modules.map((load) => load()))
  return {
    commands: loaded.flatMap((m) => ('commands' in m ? (m.commands as SlashCommand[]) : [])),
    handlers: loaded.flatMap((m) => ('handlers' in m ? (m.handlers as ComponentHandler[]) : [])),
  }
}
