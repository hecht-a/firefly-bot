import app from '@adonisjs/core/services/app'
import Goals, { GoalError, goalLines, type GoalInput } from '#features/goals'
import { GOAL_TYPES } from '#models/goal'
import { FireflyCatalog } from '#services/firefly_catalog'
import { translator, type Translator } from '#lib/i18n'
import { Colors, type Embed, type InteractionResult } from '#types/messages'
import { LIMITS, embedsReply, filterChoices, paginateLines, warningReply } from '#discord/replies'
import type { AutocompleteChoice, CommandContext, SlashCommand } from '#discord/types'

/*
 * Textes : `goals.*` (réponses) et `commands.goal.*` (définition de la
 * commande) dans resources/lang/<langue>/. Les objectifs ne dépendent pas
 * de l'IA : ils fonctionnent sans ANTHROPIC_API_KEY.
 */

const text = (value: string | number | undefined) =>
  typeof value === 'string' ? value.trim() : value === undefined ? '' : String(value)

const optional = (value: string | number | undefined) => text(value) || undefined

const goals = () => app.container.make(Goals)

/**
 * Options de `/goal add` → saisie du service.
 */
export function goalInput(options: CommandContext['options']): GoalInput {
  return {
    type: text(options.type),
    label: text(options.label),
    amount: options.amount === undefined ? undefined : Number(options.amount),
    account: optional(options.account),
    budget: optional(options.budget),
    category: optional(options.category),
    dueDate: optional(options['due-date']),
  }
}

function goalError(error: GoalError, tr: Translator): string {
  const params = { ...error.params }
  if (error.code === 'notApplicable') {
    params.type = tr.t(`goals.types.${String(error.params.type ?? '')}`)
    // Nom de l'option tel que Discord l'affiche dans la langue du bot.
    params.option = tr.t(`commands.goal.options.${String(error.params.option ?? '')}.name`)
  }
  return tr.t(`goals.errors.${error.code}`, params)
}

/* ------------------------------------------------------------------ */
/* Sous-commandes                                                       */
/* ------------------------------------------------------------------ */

type Handler = (ctx: CommandContext, tr: Translator) => Promise<InteractionResult>

const subcommandHandlers: Record<string, Handler> = {
  async add(ctx, tr) {
    const service = await goals()
    const goal = await service.add(goalInput(ctx.options), ctx.user.id)
    const [status] = await service.progress([goal])
    return embedsReply([
      {
        title: tr.t('goals.added'),
        description: goalLines(status, tr).join('\n'),
        color: Colors.success,
      },
    ])
  },

  async list(_ctx, tr) {
    const service = await goals()
    const statuses = await service.progress()
    const title = tr.t('goals.listTitle')
    if (!statuses.length) {
      return embedsReply([{ title, description: tr.t('goals.listEmpty'), color: Colors.info }])
    }
    const lines = statuses.flatMap((status, index) => [
      ...(index ? [''] : []),
      ...goalLines(status, tr),
    ])
    const embeds: Embed[] = paginateLines(lines)
      .slice(0, LIMITS.embeds)
      .map((description, index) => ({
        title: index ? undefined : title,
        description,
        color: Colors.info,
      }))
    return embedsReply(embeds)
  },

  async remove(ctx, tr) {
    const goal = await (await goals()).remove(Number(text(ctx.options.id)))
    return embedsReply([
      {
        title: tr.t('goals.removed'),
        description: `#${goal.id} · ${goal.label}`,
        color: Colors.success,
      },
    ])
  },
}

/* ------------------------------------------------------------------ */
/* Autocomplétion                                                       */
/* ------------------------------------------------------------------ */

async function suggest(option: string, value: string): Promise<AutocompleteChoice[]> {
  const named = (refs: { name: string }[]) =>
    filterChoices(
      refs.map((r) => ({ name: r.name, value: r.name })),
      value
    )
  switch (option) {
    case 'account':
      return named(await (await app.container.make(FireflyCatalog)).assetAccounts())
    case 'budget':
      return named(await (await app.container.make(FireflyCatalog)).activeBudgets())
    case 'category':
      return named(await (await app.container.make(FireflyCatalog)).categories())
    case 'id':
      return filterChoices(
        (await (await goals()).list()).map((g) => ({
          name: `#${g.id} · ${g.label}`,
          value: String(g.id),
        })),
        value
      )
    default:
      return []
  }
}

/* ------------------------------------------------------------------ */
/* Définition                                                           */
/* ------------------------------------------------------------------ */

export const commands: SlashCommand[] = [
  {
    name: 'goal',
    access: 'actor',
    ephemeral: false,
    subcommands: [
      {
        name: 'add',
        options: [
          {
            name: 'type',
            type: 'string',
            required: true,
            choices: GOAL_TYPES.map((value) => ({ name: value, value })),
          },
          { name: 'label', type: 'string', required: true, maxLength: 100 },
          { name: 'amount', type: 'number', minValue: 0.01 },
          { name: 'account', type: 'string', autocomplete: true },
          { name: 'budget', type: 'string', autocomplete: true },
          { name: 'category', type: 'string', autocomplete: true },
          { name: 'due-date', type: 'string', maxLength: 10 },
        ],
      },
      { name: 'list' },
      {
        name: 'remove',
        options: [{ name: 'id', type: 'string', required: true, autocomplete: true }],
      },
    ],

    async autocomplete(option, value) {
      try {
        return await suggest(option, value)
      } catch {
        return []
      }
    },

    async handle(ctx) {
      const tr = await translator()
      const handler = ctx.subcommand ? subcommandHandlers[ctx.subcommand] : undefined
      if (!handler) return warningReply(tr.t('goals.unknownSubcommand'))
      try {
        return await handler(ctx, tr)
      } catch (error) {
        if (error instanceof GoalError) return warningReply(goalError(error, tr))
        throw error
      }
    },
  },
]
