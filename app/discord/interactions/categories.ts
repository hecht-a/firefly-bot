import app from '@adonisjs/core/services/app'
import { CategoryError, CategoryRepository, type MatcherType } from '#services/category_repository'
import { FireflyCatalog } from '#services/firefly_catalog'
import CategorySync, { type SyncPlan } from '#features/category_sync'
import CategorySuggestions, { type CounterpartUsage } from '#features/category_suggestions'
import type { CategoryDefinition } from '#lib/categories'
import { formatEuro } from '#lib/format'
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

/* ------------------------------------------------------------------ */
/* Textes                                                               */
/* ------------------------------------------------------------------ */

const MAX_HISTORY_MONTHS = 24
const SUGGESTION_DAYS = 365
const SUGGESTION_LIMIT = 15

const TEXT = {
  commandDescription: 'Catégories et règles de classement (admins)',
  syncReminder: 'Lance /categorie sync pour appliquer dans Firefly.',
  notAppliedYet: 'Sans /categorie sync, les changements ne sont pas encore appliqués dans Firefly.',
  unknownSubcommand: 'Sous-commande inconnue.',
  nameRequired: 'Indique un nom de catégorie.',
  valueRequired: 'Indique une valeur.',
  budgetNotFound: (name: string) => `Budget « ${name} » introuvable dans Firefly (budgets actifs).`,
  incomeWithBudget: 'Une catégorie de revenus ne peut pas avoir de budget.',
  categoryNotFound: (name: string) => `Catégorie « ${name} » introuvable.`,
  invalidHistory: `Historique : entre 1 et ${MAX_HISTORY_MONTHS} mois.`,
  none: 'Aucun',
  yes: 'Oui',
  no: 'Non',
  listTitle: '🏷️ Catégories',
  listEmpty: 'Aucune catégorie.',
  noBudget: 'Sans budget',
  income: 'Revenus',
  fallbackMark: '(repli)',
  counts: (merchants: number, sources: number, bills: number) =>
    `${merchants} commerçant(s) · ${sources} source(s) · ${bills} abonnement(s)`,
  kind: { expense: 'Dépense', income: 'Revenu' },
  fields: {
    kind: 'Type',
    budget: 'Budget',
    fallback: 'Repli du budget',
    merchants: 'Commerçants',
    sources: 'Sources de revenus',
    bills: 'Abonnements',
  },
  added: (name: string) => `✅ Catégorie « ${name} » ajoutée`,
  removed: (name: string) => `🗑️ Catégorie « ${name} » supprimée`,
  removedDetails:
    'La catégorie Firefly n’est pas supprimée ; ses règles seront retirées au prochain /categorie sync.',
  budgetSet: (name: string, budget: string | null) =>
    budget ? `✅ « ${name} » rattachée au budget « ${budget} »` : `✅ « ${name} » sans budget`,
  fallbackSet: (name: string, on: boolean) =>
    on
      ? `✅ « ${name} » est la catégorie de repli de son budget`
      : `✅ « ${name} » n’est plus une catégorie de repli`,
  attached: (value: string, name: string) => `✅ « ${value} » rattaché à « ${name} »`,
  movedFrom: (previous: string) => `Retiré de « ${previous} ».`,
  detached: (value: string, owner: string) => `✅ « ${value} » détaché de « ${owner} »`,
  types: { merchant: 'Commerçant', source: 'Source', bill: 'Abonnement' } satisfies Record<
    MatcherType,
    string
  >,
  sync: {
    titleDryRun: '🧪 Simulation de synchronisation',
    title: '🔄 Catégories synchronisées',
    createCategories: 'Catégories à créer',
    createGroup: 'Groupe de règles',
    createGroupValue: 'À créer',
    createRules: 'Règles à créer',
    updateRules: 'Règles à mettre à jour',
    deleteRules: 'Règles à supprimer',
    unchangedRules: 'Règles inchangées',
    dryRun: 'Simulation : rien n’a été modifié dans Firefly.',
    done: 'Synchronisé (historique non reclassé : ajoute `historique`).',
    doneWithHistory: (start: string, end: string) =>
      `Synchronisé, historique reclassé du ${start} au ${end}.`,
    empty: '(aucune)',
  },
  suggestions: {
    title: '💡 À classer (12 derniers mois)',
    merchants: (count: number) => `__Commerçants sans catégorie (${count})__`,
    sources: (count: number) => `__Sources de revenus sans catégorie (${count})__`,
    bills: (count: number) => `__Abonnements non classés (${count})__`,
    nothing: 'Rien à classer.',
    more: (count: number) => `… et ${count} autre(s)`,
    hint: 'Rattache-les avec /categorie rattacher.',
  },
  subcommands: {
    liste: 'Toutes les catégories, par budget',
    voir: 'Détail d’une catégorie',
    ajouter: 'Ajoute une catégorie',
    supprimer: 'Supprime une catégorie (la catégorie Firefly est conservée)',
    budget: 'Budget associé à une catégorie',
    repli: 'Catégorie par défaut de son budget',
    rattacher: 'Rattache un commerçant, une source ou un abonnement',
    detacher: 'Détache un commerçant, une source ou un abonnement',
    sync: 'Applique les catégories dans Firefly',
    suggestions: 'Commerçants, sources et abonnements à classer',
  },
  options: {
    nom: 'Catégorie',
    nouveauNom: 'Nom de la catégorie',
    budget: 'Budget Firefly (vide = aucun)',
    revenu: 'Catégorie de revenus',
    actif: 'Catégorie de repli du budget',
    type: 'Type de correspondance',
    valeurRattacher: 'Compte ou abonnement Firefly (préfixé par son type)',
    valeurDetacher: 'Valeur rattachée',
    simulation: 'Affiche le plan sans rien modifier',
    historique: `Reclasse aussi les N derniers mois (1 à ${MAX_HISTORY_MONTHS})`,
  },
} as const

const TYPE_CHOICES: { name: string; value: string; type: MatcherType }[] = [
  { name: 'commercant', value: 'commercant', type: 'merchant' },
  { name: 'source', value: 'source', type: 'source' },
  { name: 'abonnement', value: 'abonnement', type: 'bill' },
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

function done(title: string, details: string[] = []): InteractionResult {
  return embedsReply([
    {
      title,
      description: [...details, TEXT.syncReminder].join('\n'),
      color: Colors.success,
    },
  ])
}

/** Budget actif de Firefly, par nom (insensible à la casse). */
async function resolveBudget(name: string): Promise<string | null> {
  const catalog = await app.container.make(FireflyCatalog)
  return (await catalog.budgetByName(name))?.name ?? null
}

function field(name: string, values: string[] | string, inline = false): EmbedField {
  const value = Array.isArray(values) ? values.join(', ') : values
  return { name, value: truncate(value || TEXT.none, LIMITS.fieldValue), inline }
}

/* ------------------------------------------------------------------ */
/* Affichage                                                            */
/* ------------------------------------------------------------------ */

function categoryLine(category: CategoryDefinition): string {
  const fallback = category.fallback ? ` ${TEXT.fallbackMark}` : ''
  const counts = TEXT.counts(
    category.merchants?.length ?? 0,
    category.sources?.length ?? 0,
    category.bills?.length ?? 0
  )
  return `• **${category.name}**${fallback} — ${counts}`
}

/**
 * Lignes de `/categorie liste` : dépenses groupées par budget, puis revenus.
 */
export function listLines(categories: CategoryDefinition[]): string[] {
  const groups = new Map<string, CategoryDefinition[]>()
  for (const category of categories.filter((c) => c.kind !== 'income')) {
    const key = category.budget ?? TEXT.noBudget
    groups.set(key, [...(groups.get(key) ?? []), category])
  }
  const income = categories.filter((c) => c.kind === 'income')
  if (income.length) groups.set(TEXT.income, income)
  return [...groups.entries()].flatMap(([title, items], index) => [
    ...(index ? [''] : []),
    `__${title}__`,
    ...items.map(categoryLine),
  ])
}

function listEmbeds(categories: CategoryDefinition[]): Embed[] {
  if (!categories.length) return [{ title: TEXT.listTitle, description: TEXT.listEmpty }]
  return paginateLines(listLines(categories))
    .slice(0, LIMITS.embeds)
    .map((description, index) => ({
      title: index ? undefined : TEXT.listTitle,
      description,
      color: Colors.info,
    }))
}

function detailEmbed(category: CategoryDefinition): Embed {
  return {
    title: `🏷️ ${category.name}`,
    color: Colors.info,
    fields: [
      field(TEXT.fields.kind, TEXT.kind[category.kind ?? 'expense'], true),
      field(TEXT.fields.budget, category.budget ?? TEXT.none, true),
      field(TEXT.fields.fallback, category.fallback ? TEXT.yes : TEXT.no, true),
      field(TEXT.fields.merchants, category.merchants ?? []),
      field(TEXT.fields.sources, category.sources ?? []),
      field(TEXT.fields.bills, category.bills ?? []),
    ],
  }
}

function planEmbed(plan: SyncPlan, dryRun: boolean, history?: { start: string; end: string }) {
  const items = (values: string[]) => (values.length ? values : [TEXT.sync.empty])
  const footer = dryRun
    ? TEXT.sync.dryRun
    : history
      ? TEXT.sync.doneWithHistory(history.start, history.end)
      : TEXT.sync.done
  const fields = [
    field(TEXT.sync.createCategories, items(plan.createCategories)),
    ...(plan.createGroup ? [field(TEXT.sync.createGroup, TEXT.sync.createGroupValue)] : []),
    field(TEXT.sync.createRules, items(plan.createRules).join('\n')),
    field(TEXT.sync.updateRules, items(plan.updateRules).join('\n')),
    field(TEXT.sync.deleteRules, items(plan.deleteRules).join('\n')),
    field(TEXT.sync.unchangedRules, String(plan.unchangedRules), true),
  ]
  return {
    title: dryRun ? TEXT.sync.titleDryRun : TEXT.sync.title,
    description: dryRun ? `${footer}\n${TEXT.notAppliedYet}` : footer,
    color: dryRun ? Colors.pending : Colors.success,
    fields,
  }
}

function usageLine(usage: CounterpartUsage): string {
  const budget = usage.budget ? ` · ${usage.budget}` : ''
  const hint = usage.suggestion ? ` → ${usage.suggestion} ?` : ''
  return `• ${usage.name} · ${usage.count} op. · ${formatEuro(usage.total)}${budget}${hint}`
}

function section(title: string, lines: string[]): string[] {
  if (!lines.length) return []
  const shown = lines.slice(0, SUGGESTION_LIMIT)
  const more = lines.length - shown.length
  return [title, ...shown, ...(more > 0 ? [TEXT.suggestions.more(more)] : []), '']
}

/* ------------------------------------------------------------------ */
/* Sous-commandes                                                       */
/* ------------------------------------------------------------------ */

type Handler = (ctx: CommandContext) => Promise<InteractionResult>

const subcommandHandlers: Record<string, Handler> = {
  async liste() {
    const config = await (await repository()).load()
    return embedsReply(listEmbeds(config.categories))
  },

  async voir(ctx) {
    const name = text(ctx.options.nom).toLowerCase()
    const config = await (await repository()).load()
    const category = config.categories.find((c) => c.name.toLowerCase() === name)
    if (!category) return warningReply(TEXT.categoryNotFound(text(ctx.options.nom)))
    return embedsReply([detailEmbed(category)])
  },

  async ajouter(ctx) {
    const name = text(ctx.options.nom)
    if (!name) return warningReply(TEXT.nameRequired)
    const income = bool(ctx.options.revenu)
    const budgetInput = text(ctx.options.budget)
    if (income && budgetInput) return warningReply(TEXT.incomeWithBudget)
    let budget: string | undefined
    if (budgetInput) {
      budget = (await resolveBudget(budgetInput)) ?? undefined
      if (!budget) return warningReply(TEXT.budgetNotFound(budgetInput))
    }
    await (await repository()).add({ name, kind: income ? 'income' : 'expense', budget })
    return done(TEXT.added(name))
  },

  async supprimer(ctx) {
    const name = text(ctx.options.nom)
    await (await repository()).remove(name)
    return done(TEXT.removed(name), [TEXT.removedDetails])
  },

  async budget(ctx) {
    const name = text(ctx.options.nom)
    const input = text(ctx.options.budget)
    const budget = input ? await resolveBudget(input) : null
    if (input && !budget) return warningReply(TEXT.budgetNotFound(input))
    await (await repository()).setBudget(name, budget)
    return done(TEXT.budgetSet(name, budget))
  },

  async repli(ctx) {
    const name = text(ctx.options.nom)
    const on = bool(ctx.options.actif)
    await (await repository()).setFallback(name, on)
    return done(TEXT.fallbackSet(name, on))
  },

  async rattacher(ctx) {
    const name = text(ctx.options.nom)
    const type = matcherType(ctx.options.type)
    const value = text(ctx.options.valeur)
    if (!type) return warningReply(TEXT.unknownSubcommand)
    if (!value) return warningReply(TEXT.valueRequired)
    const previous = await (await repository()).attach(name, type, value)
    const moved = previous && previous.toLowerCase() !== name.toLowerCase()
    return done(TEXT.attached(value, name), moved ? [TEXT.movedFrom(previous)] : [])
  },

  async detacher(ctx) {
    const type = matcherType(ctx.options.type)
    const value = text(ctx.options.valeur)
    if (!type) return warningReply(TEXT.unknownSubcommand)
    if (!value) return warningReply(TEXT.valueRequired)
    const owner = await (await repository()).detach(type, value)
    return done(TEXT.detached(value, owner ?? TEXT.none))
  },

  async sync(ctx) {
    const dryRun = bool(ctx.options.simulation)
    const months = ctx.options.historique === undefined ? null : Number(ctx.options.historique)
    if (months !== null && (!Number.isInteger(months) || months < 1 || months > MAX_HISTORY_MONTHS))
      return warningReply(TEXT.invalidHistory)
    const history = months ? lastDays(Math.round(months * 30.5)) : undefined
    const sync = await app.container.make(CategorySync)
    const plan = await sync.run({ dryRun, history })
    return embedsReply([planEmbed(plan, dryRun, history)])
  },

  async suggestions() {
    const suggestions = await app.container.make(CategorySuggestions)
    const report = await suggestions.build(lastDays(SUGGESTION_DAYS))
    const lines = [
      ...section(
        TEXT.suggestions.merchants(report.merchants.length),
        report.merchants.map(usageLine)
      ),
      ...section(TEXT.suggestions.sources(report.sources.length), report.sources.map(usageLine)),
      ...section(
        TEXT.suggestions.bills(report.bills.length),
        report.bills.map((b) => `• ${b}`)
      ),
    ]
    const description = lines.length
      ? `${lines.join('\n')}\n${TEXT.suggestions.hint}`
      : TEXT.suggestions.nothing
    return embedsReply([
      {
        title: TEXT.suggestions.title,
        description: truncate(description, LIMITS.description),
        color: Colors.info,
      },
    ])
  },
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
async function fireflyCounterparts(): Promise<{ name: string; value: string }[]> {
  const catalog = await app.container.make(FireflyCatalog)
  const [merchants, sources, bills] = await Promise.all([
    catalog.expenseAccounts(),
    catalog.revenueAccounts(),
    catalog.bills(),
  ])
  const labelled = (type: MatcherType, refs: { name: string }[]) =>
    refs.map((r) => ({ name: `${TEXT.types[type]} · ${r.name}`, value: r.name }))
  return [
    ...labelled('merchant', merchants),
    ...labelled('source', sources),
    ...labelled('bill', bills),
  ]
}

/** `valeur` de `detacher` : valeurs déjà rattachées, avec leur catégorie. */
async function attachedValues(): Promise<{ name: string; value: string }[]> {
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
        name: `${TEXT.types[type]} · ${value} → ${category.name}`,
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
    return filterChoices(await fireflyCounterparts(), value)
  }
  if (option === 'valeur' && subcommand === 'detacher') {
    return filterChoices(await attachedValues(), value)
  }
  return []
}

/* ------------------------------------------------------------------ */
/* Définition                                                           */
/* ------------------------------------------------------------------ */

const nameOption = {
  name: 'nom',
  description: TEXT.options.nom,
  type: 'string',
  required: true,
  autocomplete: true,
} as const

const typeOption = {
  name: 'type',
  description: TEXT.options.type,
  type: 'string',
  required: true,
  choices: TYPE_CHOICES.map(({ name, value }) => ({ name, value })),
} as const

const budgetOption = {
  name: 'budget',
  description: TEXT.options.budget,
  type: 'string',
  autocomplete: true,
} as const

export const commands: SlashCommand[] = [
  {
    name: 'categorie',
    description: TEXT.commandDescription,
    access: 'admin',
    ephemeral: true,
    subcommands: [
      { name: 'liste', description: TEXT.subcommands.liste },
      { name: 'voir', description: TEXT.subcommands.voir, options: [nameOption] },
      {
        name: 'ajouter',
        description: TEXT.subcommands.ajouter,
        options: [
          {
            name: 'nom',
            description: TEXT.options.nouveauNom,
            type: 'string',
            required: true,
            maxLength: 100,
          },
          budgetOption,
          { name: 'revenu', description: TEXT.options.revenu, type: 'boolean' },
        ],
      },
      { name: 'supprimer', description: TEXT.subcommands.supprimer, options: [nameOption] },
      { name: 'budget', description: TEXT.subcommands.budget, options: [nameOption, budgetOption] },
      {
        name: 'repli',
        description: TEXT.subcommands.repli,
        options: [
          nameOption,
          { name: 'actif', description: TEXT.options.actif, type: 'boolean', required: true },
        ],
      },
      {
        name: 'rattacher',
        description: TEXT.subcommands.rattacher,
        options: [
          nameOption,
          typeOption,
          {
            name: 'valeur',
            description: TEXT.options.valeurRattacher,
            type: 'string',
            required: true,
            autocomplete: true,
          },
        ],
      },
      {
        name: 'detacher',
        description: TEXT.subcommands.detacher,
        options: [
          typeOption,
          {
            name: 'valeur',
            description: TEXT.options.valeurDetacher,
            type: 'string',
            required: true,
            autocomplete: true,
          },
        ],
      },
      {
        name: 'sync',
        description: TEXT.subcommands.sync,
        options: [
          { name: 'simulation', description: TEXT.options.simulation, type: 'boolean' },
          {
            name: 'historique',
            description: TEXT.options.historique,
            type: 'integer',
            minValue: 1,
          },
        ],
      },
      { name: 'suggestions', description: TEXT.subcommands.suggestions },
    ],

    async autocomplete(option, value, subcommand) {
      try {
        return await suggest(option, value, subcommand)
      } catch {
        return []
      }
    },

    async handle(ctx) {
      const handler = ctx.subcommand ? subcommandHandlers[ctx.subcommand] : undefined
      if (!handler) return warningReply(TEXT.unknownSubcommand)
      try {
        return await handler(ctx)
      } catch (error) {
        if (error instanceof CategoryError) return warningReply(error.message)
        throw error
      }
    },
  },
]
