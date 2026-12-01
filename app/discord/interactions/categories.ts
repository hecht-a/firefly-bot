import app from '@adonisjs/core/services/app'
import { CategoryError, CategoryRepository, type MatcherType } from '#services/category_repository'
import { FireflyCatalog } from '#services/firefly_catalog'
import CategorySync, { type SyncPlan } from '#features/category_sync'
import CategorySuggestions, { type CounterpartUsage } from '#features/category_suggestions'
import type { CategoryDefinition } from '#lib/categories'
import { translator, type Translator } from '#lib/i18n'
import { lastDays } from '#lib/period'
import { Colors, type Embed, type EmbedField, type InteractionResult } from '#types/messages'
import {
  LIMITS,
  embedsReply,
  filterChoices,
  paginateLines,
  truncate,
  warningReply,
} from '#discord/replies'
import type { AutocompleteChoice, CommandContext, SlashCommand } from '#discord/types'

/*
 * Textes : `categories.*` (réponses) et `commands.categorie.*` (définition de
 * la commande) dans resources/lang/<langue>/.
 */

const MAX_HISTORY_MONTHS = 24
const SUGGESTION_DAYS = 365
const SUGGESTION_LIMIT = 15

/** Valeurs (internes) de l'option `type` ; libellés traduits dans commands.json. */
const TYPE_CHOICES: { value: string; type: MatcherType }[] = [
  { value: 'commercant', type: 'merchant' },
  { value: 'source', type: 'source' },
  { value: 'abonnement', type: 'bill' },
]

/* ------------------------------------------------------------------ */
/* Outils                                                               */
/* ------------------------------------------------------------------ */

const text = (value: string | number | undefined) =>
  typeof value === 'string' ? value.trim() : value === undefined ? '' : String(value)

const bool = (value: string | number | undefined) => value === 'true'

const repository = () => app.container.make(CategoryRepository)

function matcherType(value: string | number | undefined): MatcherType | null {
  return TYPE_CHOICES.find((c) => c.value === text(value))?.type ?? null
}

function done(title: string, tr: Translator, details: string[] = []): InteractionResult {
  return embedsReply([
    {
      title,
      description: [...details, tr.t('categories.syncReminder')].join('\n'),
      color: Colors.success,
    },
  ])
}

/** Budget actif de Firefly, par nom (insensible à la casse). */
async function resolveBudget(name: string): Promise<string | null> {
  const catalog = await app.container.make(FireflyCatalog)
  return (await catalog.budgetByName(name))?.name ?? null
}

function field(name: string, values: string[] | string, tr: Translator, inline = false) {
  const value = Array.isArray(values) ? values.join(', ') : values
  return {
    name,
    value: truncate(value || tr.t('categories.none'), LIMITS.fieldValue),
    inline,
  } satisfies EmbedField
}

/* ------------------------------------------------------------------ */
/* Affichage                                                            */
/* ------------------------------------------------------------------ */

function categoryLine(category: CategoryDefinition, tr: Translator): string {
  const fallback = category.fallback ? ` ${tr.t('categories.fallbackMark')}` : ''
  const counts = tr.t('categories.counts', {
    merchants: category.merchants?.length ?? 0,
    sources: category.sources?.length ?? 0,
    bills: category.bills?.length ?? 0,
  })
  return `• **${category.name}**${fallback} — ${counts}`
}

/**
 * Lignes de `/categorie liste` : dépenses groupées par budget, puis revenus.
 */
export function listLines(categories: CategoryDefinition[], tr: Translator): string[] {
  const groups = new Map<string, CategoryDefinition[]>()
  for (const category of categories.filter((c) => c.kind !== 'income')) {
    const key = category.budget ?? tr.t('categories.noBudget')
    groups.set(key, [...(groups.get(key) ?? []), category])
  }
  const income = categories.filter((c) => c.kind === 'income')
  if (income.length) groups.set(tr.t('categories.income'), income)
  return [...groups.entries()].flatMap(([title, items], index) => [
    ...(index ? [''] : []),
    `__${title}__`,
    ...items.map((category) => categoryLine(category, tr)),
  ])
}

function listEmbeds(categories: CategoryDefinition[], tr: Translator): Embed[] {
  const title = tr.t('categories.listTitle')
  if (!categories.length) return [{ title, description: tr.t('categories.listEmpty') }]
  return paginateLines(listLines(categories, tr))
    .slice(0, LIMITS.embeds)
    .map((description, index) => ({
      title: index ? undefined : title,
      description,
      color: Colors.info,
    }))
}

function detailEmbed(category: CategoryDefinition, tr: Translator): Embed {
  const label = (key: string) => tr.t(`categories.fields.${key}`)
  return {
    title: `🏷️ ${category.name}`,
    color: Colors.info,
    fields: [
      field(label('kind'), tr.t(`categories.kind.${category.kind ?? 'expense'}`), tr, true),
      field(label('budget'), category.budget ?? tr.t('categories.none'), tr, true),
      field(
        label('fallback'),
        tr.t(category.fallback ? 'categories.yes' : 'categories.no'),
        tr,
        true
      ),
      field(label('merchants'), category.merchants ?? [], tr),
      field(label('sources'), category.sources ?? [], tr),
      field(label('bills'), category.bills ?? [], tr),
    ],
  }
}

function planEmbed(
  plan: SyncPlan,
  dryRun: boolean,
  tr: Translator,
  history?: { start: string; end: string }
) {
  const sync = (key: string, data?: Record<string, unknown>) => tr.t(`categories.sync.${key}`, data)
  const items = (values: string[]) => (values.length ? values : [sync('empty')])
  const footer = dryRun ? sync('dryRun') : history ? sync('doneWithHistory', history) : sync('done')
  const fields = [
    field(sync('createCategories'), items(plan.createCategories), tr),
    ...(plan.createGroup ? [field(sync('createGroup'), sync('createGroupValue'), tr)] : []),
    field(sync('createRules'), items(plan.createRules).join('\n'), tr),
    field(sync('updateRules'), items(plan.updateRules).join('\n'), tr),
    field(sync('deleteRules'), items(plan.deleteRules).join('\n'), tr),
    field(sync('unchangedRules'), String(plan.unchangedRules), tr, true),
  ]
  return {
    title: dryRun ? sync('titleDryRun') : sync('title'),
    description: dryRun ? `${footer}\n${tr.t('categories.notAppliedYet')}` : footer,
    color: dryRun ? Colors.pending : Colors.success,
    fields,
  }
}

function usageLine(usage: CounterpartUsage, tr: Translator): string {
  const budget = usage.budget ? ` · ${usage.budget}` : ''
  const hint = usage.suggestion ? ` → ${usage.suggestion} ?` : ''
  const count = tr.t('categories.suggestions.operations', { count: usage.count })
  return `• ${usage.name} · ${count} · ${tr.money(usage.total)}${budget}${hint}`
}

function section(title: string, lines: string[], tr: Translator): string[] {
  if (!lines.length) return []
  const shown = lines.slice(0, SUGGESTION_LIMIT)
  const more = lines.length - shown.length
  return [
    title,
    ...shown,
    ...(more > 0 ? [tr.t('categories.suggestions.more', { count: more })] : []),
    '',
  ]
}

/* ------------------------------------------------------------------ */
/* Sous-commandes                                                       */
/* ------------------------------------------------------------------ */

type Handler = (ctx: CommandContext, tr: Translator) => Promise<InteractionResult>

const subcommandHandlers: Record<string, Handler> = {
  async liste(_ctx, tr) {
    const config = await (await repository()).load()
    return embedsReply(listEmbeds(config.categories, tr))
  },

  async voir(ctx, tr) {
    const name = text(ctx.options.nom).toLowerCase()
    const config = await (await repository()).load()
    const category = config.categories.find((c) => c.name.toLowerCase() === name)
    if (!category) {
      return warningReply(tr.t('categories.errors.notFound', { name: text(ctx.options.nom) }))
    }
    return embedsReply([detailEmbed(category, tr)])
  },

  async ajouter(ctx, tr) {
    const name = text(ctx.options.nom)
    if (!name) return warningReply(tr.t('categories.nameRequired'))
    const income = bool(ctx.options.revenu)
    const budgetInput = text(ctx.options.budget)
    if (income && budgetInput) return warningReply(tr.t('categories.incomeWithBudget'))
    let budget: string | undefined
    if (budgetInput) {
      budget = (await resolveBudget(budgetInput)) ?? undefined
      if (!budget) return warningReply(tr.t('categories.budgetNotFound', { name: budgetInput }))
    }
    await (await repository()).add({ name, kind: income ? 'income' : 'expense', budget })
    return done(tr.t('categories.added', { name }), tr)
  },

  async supprimer(ctx, tr) {
    const name = text(ctx.options.nom)
    await (await repository()).remove(name)
    return done(tr.t('categories.removed', { name }), tr, [tr.t('categories.removedDetails')])
  },

  async budget(ctx, tr) {
    const name = text(ctx.options.nom)
    const input = text(ctx.options.budget)
    const budget = input ? await resolveBudget(input) : null
    if (input && !budget) return warningReply(tr.t('categories.budgetNotFound', { name: input }))
    await (await repository()).setBudget(name, budget)
    return done(
      budget
        ? tr.t('categories.budgetSet', { name, budget })
        : tr.t('categories.budgetCleared', { name }),
      tr
    )
  },

  async repli(ctx, tr) {
    const name = text(ctx.options.nom)
    const on = bool(ctx.options.actif)
    await (await repository()).setFallback(name, on)
    return done(tr.t(on ? 'categories.fallbackOn' : 'categories.fallbackOff', { name }), tr)
  },

  async rattacher(ctx, tr) {
    const name = text(ctx.options.nom)
    const type = matcherType(ctx.options.type)
    const value = text(ctx.options.valeur)
    if (!type) return warningReply(tr.t('categories.unknownSubcommand'))
    if (!value) return warningReply(tr.t('categories.valueRequired'))
    const previous = await (await repository()).attach(name, type, value)
    const moved = previous && previous.toLowerCase() !== name.toLowerCase()
    return done(
      tr.t('categories.attached', { value, name }),
      tr,
      moved ? [tr.t('categories.movedFrom', { previous })] : []
    )
  },

  async detacher(ctx, tr) {
    const type = matcherType(ctx.options.type)
    const value = text(ctx.options.valeur)
    if (!type) return warningReply(tr.t('categories.unknownSubcommand'))
    if (!value) return warningReply(tr.t('categories.valueRequired'))
    const owner = await (await repository()).detach(type, value)
    return done(tr.t('categories.detached', { value, owner: owner ?? tr.t('categories.none') }), tr)
  },

  async sync(ctx, tr) {
    const dryRun = bool(ctx.options.simulation)
    const months = ctx.options.historique === undefined ? null : Number(ctx.options.historique)
    if (months !== null && (!Number.isInteger(months) || months < 1 || months > MAX_HISTORY_MONTHS))
      return warningReply(tr.t('categories.invalidHistory', { max: MAX_HISTORY_MONTHS }))
    const history = months ? lastDays(Math.round(months * 30.5)) : undefined
    const sync = await app.container.make(CategorySync)
    const plan = await sync.run({ dryRun, history })
    return embedsReply([planEmbed(plan, dryRun, tr, history)])
  },

  async suggestions(_ctx, tr) {
    const suggestions = await app.container.make(CategorySuggestions)
    const report = await suggestions.build(lastDays(SUGGESTION_DAYS))
    const heading = (key: string, count: number) => tr.t(`categories.suggestions.${key}`, { count })
    const lines = [
      ...section(
        heading('merchants', report.merchants.length),
        report.merchants.map((usage) => usageLine(usage, tr)),
        tr
      ),
      ...section(
        heading('sources', report.sources.length),
        report.sources.map((usage) => usageLine(usage, tr)),
        tr
      ),
      ...section(
        heading('bills', report.bills.length),
        report.bills.map((b) => `• ${b}`),
        tr
      ),
    ]
    const description = lines.length
      ? `${lines.join('\n')}\n${tr.t('categories.suggestions.hint')}`
      : tr.t('categories.suggestions.nothing')
    return embedsReply([
      {
        title: tr.t('categories.suggestions.title'),
        description: truncate(description, LIMITS.description),
        color: Colors.info,
      },
    ])
  },
}

/**
 * Erreur métier du dépôt de catégories, traduite (`categories.errors.<code>`).
 */
function categoryError(error: CategoryError, tr: Translator): string {
  return tr.t(`categories.errors.${error.code}`, error.params)
}

/* ------------------------------------------------------------------ */
/* Autocomplétion                                                       */
/* ------------------------------------------------------------------ */

/**
 * `valeur` de `rattacher` : l'autocomplétion ne connaît pas l'option `type`
 * déjà saisie ; on propose donc l'union des commerçants, sources et
 * abonnements Firefly, libellés préfixés par leur type. La valeur reste le
 * nom brut : c'est l'option `type` qui décide du rattachement.
 */
async function fireflyCounterparts(tr: Translator): Promise<{ name: string; value: string }[]> {
  const catalog = await app.container.make(FireflyCatalog)
  const [merchants, sources, bills] = await Promise.all([
    catalog.expenseAccounts(),
    catalog.revenueAccounts(),
    catalog.bills(),
  ])
  const labelled = (type: MatcherType, refs: { name: string }[]) =>
    refs.map((r) => ({ name: `${tr.t(`categories.types.${type}`)} · ${r.name}`, value: r.name }))
  return [
    ...labelled('merchant', merchants),
    ...labelled('source', sources),
    ...labelled('bill', bills),
  ]
}

/** `valeur` de `detacher` : valeurs déjà rattachées, avec leur catégorie. */
async function attachedValues(tr: Translator): Promise<{ name: string; value: string }[]> {
  const config = await (await repository()).load()
  return config.categories.flatMap((category) =>
    (
      [
        ['merchant', category.merchants],
        ['source', category.sources],
        ['bill', category.bills],
      ] as const
    ).flatMap(([type, values]) =>
      (values ?? []).map((value) => ({
        name: `${tr.t(`categories.types.${type}`)} · ${value} → ${category.name}`,
        value,
      }))
    )
  )
}

async function suggest(
  option: string,
  value: string,
  subcommand?: string
): Promise<AutocompleteChoice[]> {
  if (option === 'nom' && subcommand !== 'ajouter') {
    const config = await (await repository()).load()
    return filterChoices(
      config.categories.map((c) => ({ name: c.name, value: c.name })),
      value
    )
  }
  if (option === 'budget') {
    const budgets = await (await app.container.make(FireflyCatalog)).activeBudgets()
    return filterChoices(
      budgets.map((b) => ({ name: b.name, value: b.name })),
      value
    )
  }
  if (option === 'valeur' && subcommand === 'rattacher') {
    return filterChoices(await fireflyCounterparts(await translator()), value)
  }
  if (option === 'valeur' && subcommand === 'detacher') {
    return filterChoices(await attachedValues(await translator()), value)
  }
  return []
}

/* ------------------------------------------------------------------ */
/* Définition                                                           */
/* ------------------------------------------------------------------ */

const nameOption = { name: 'nom', type: 'string', required: true, autocomplete: true } as const

const typeOption = {
  name: 'type',
  type: 'string',
  required: true,
  choices: TYPE_CHOICES.map(({ value }) => ({ name: value, value })),
} as const

const budgetOption = { name: 'budget', type: 'string', autocomplete: true } as const

const valueOption = { name: 'valeur', type: 'string', required: true, autocomplete: true } as const

export const commands: SlashCommand[] = [
  {
    name: 'categorie',
    access: 'admin',
    ephemeral: true,
    subcommands: [
      { name: 'liste' },
      { name: 'voir', options: [nameOption] },
      {
        name: 'ajouter',
        options: [
          { name: 'nom', type: 'string', required: true, maxLength: 100 },
          budgetOption,
          { name: 'revenu', type: 'boolean' },
        ],
      },
      { name: 'supprimer', options: [nameOption] },
      { name: 'budget', options: [nameOption, budgetOption] },
      {
        name: 'repli',
        options: [nameOption, { name: 'actif', type: 'boolean', required: true }],
      },
      { name: 'rattacher', options: [nameOption, typeOption, valueOption] },
      { name: 'detacher', options: [typeOption, valueOption] },
      {
        name: 'sync',
        options: [
          { name: 'simulation', type: 'boolean' },
          { name: 'historique', type: 'integer', minValue: 1 },
        ],
      },
      { name: 'suggestions' },
    ],

    async autocomplete(option, value, subcommand) {
      try {
        return await suggest(option, value, subcommand)
      } catch {
        return []
      }
    },

    async handle(ctx) {
      const tr = await translator()
      const handler = ctx.subcommand ? subcommandHandlers[ctx.subcommand] : undefined
      if (!handler) return warningReply(tr.t('categories.unknownSubcommand'))
      try {
        return await handler(ctx, tr)
      } catch (error) {
        if (error instanceof CategoryError) return warningReply(categoryError(error, tr))
        throw error
      }
    },
  },
]
