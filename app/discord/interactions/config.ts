import app from '@adonisjs/core/services/app'
import { SettingsService } from '#services/settings_service'
import { FireflyCatalog } from '#services/firefly_catalog'
import { registerSchedules } from '#services/schedules'
import {
  DEFAULT_SETTINGS,
  InvalidSettingError,
  isValidCron,
  type BotSettings,
  type ScheduledTask,
  type SettingKey,
} from '#settings/schema'
import { formatEuro } from '#lib/format'
import { Colors, type EmbedField, type InteractionResult } from '#types/messages'
import { LIMITS, embedsReply, filterChoices, truncate, warningReply } from '#discord/replies'
import type { CommandContext, SlashCommand } from '#discord/types'

/* ------------------------------------------------------------------ */
/* Textes                                                               */
/* ------------------------------------------------------------------ */

const TEXT = {
  commandDescription: 'Réglages du bot (admins)',
  savedTitle: '✅ Réglage enregistré',
  oldValue: 'Ancienne valeur',
  newValue: 'Nouvelle valeur',
  overviewTitle: '⚙️ Réglages du bot',
  none: 'Aucun',
  noneFeminine: 'Aucune',
  adminsOnly: 'Aucun (admins seulement)',
  noReminder: 'Aucun rappel',
  unknownSubcommand: 'Sous-commande inconnue.',
  accountNotFound: (name: string) => `Compte d’actif « ${name} » introuvable dans Firefly.`,
  accountRequired: 'Indique un compte.',
  prefixRequired: 'Indique un préfixe.',
  consentRequired: 'Indique une date (AAAA-MM-JJ) ou `aucun: True` pour désactiver le rappel.',
  invalidCron: (cron: string) =>
    `Expression cron invalide : \`${cron}\`. 5 champs attendus (minute heure jour mois jour-de-semaine), ex. \`12 10 * * 0\`.`,
  notInList: (value: string) => `« ${value} » n’est pas dans la liste.`,
  labels: {
    channels: 'Salons',
    actorRoleId: 'Rôle autorisé',
    alertThreshold: 'Seuil des grosses dépenses',
    currency: 'Devise',
    locale: 'Langue',
    savingsAccounts: 'Comptes d’épargne',
    checkingAccount: 'Compte courant',
    consentExpires: 'Fin du consentement bancaire',
    ruleGroups: 'Groupes de règles',
    schedule: 'Planning',
    bankRawPrefixes: 'Préfixes des libellés bancaires',
  } satisfies Record<SettingKey, string>,
  channels: { finances: 'Finances', reports: 'Rapports', logs: 'Logs' },
  ruleGroups: { labels: 'Libellés', budgets: 'Budgets', categories: 'Catégories' },
  tasks: {
    check: 'Vérification des opérations',
    triage: 'Tri hebdomadaire',
    monthlyReport: 'Rapport mensuel',
    consentReminder: 'Rappel du consentement',
  } satisfies Record<ScheduledTask, string>,
  weekdays: ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'],
  cron: {
    hourly: (minute: string) => `toutes les heures à la minute ${minute}`,
    daily: (time: string) => `tous les jours à ${time}`,
    weekly: (day: string, time: string) => `chaque ${day} à ${time}`,
    monthly: (day: string, time: string) => `le ${day} de chaque mois à ${time}`,
    custom: 'personnalisé',
  },
  subcommands: {
    voir: 'Affiche tous les réglages',
    salon: 'Salon d’un type de message',
    role: 'Rôle autorisé à agir (budgets, règles, /depense)',
    seuil: 'Seuil des grosses dépenses',
    langue: 'Langue du bot',
    devise: 'Devise d’affichage',
    epargne: 'Comptes d’épargne du rapport mensuel',
    compteCourant: 'Compte débité par /depense',
    consentement: 'Date de fin du consentement bancaire',
    groupes: 'Groupes de règles Firefly utilisés par le bot',
    horaire: 'Horaire d’une tâche planifiée',
    prefixes: 'Débuts des libellés bruts de la banque',
  },
  options: {
    type: 'Type de message',
    salon: 'Salon',
    role: 'Rôle (vide = admins seulement)',
    montant: 'Montant en euros',
    langue: 'Langue',
    devise: 'Code ISO à 3 lettres (EUR)',
    action: 'Action',
    compte: 'Compte d’actif Firefly',
    date: 'Date AAAA-MM-JJ',
    aucun: 'Désactiver le rappel',
    groupe: 'Groupe',
    nom: 'Nom du groupe dans Firefly',
    tache: 'Tâche',
    cron: 'Cron à 5 champs, ex. « 12 10 * * 0 » = dimanche 10:12',
    prefixe: 'Début de libellé, ex. « PAIEMENT PAR CARTE »',
  },
  actions: {
    add: 'ajouter',
    remove: 'retirer',
    clear: 'vider',
    reset: 'reinitialiser',
  },
} as const

/* ------------------------------------------------------------------ */
/* Affichage                                                            */
/* ------------------------------------------------------------------ */

const pad = (value: string) => value.padStart(2, '0')
const isNumber = (part: string) => /^\d+$/.test(part)

/**
 * Description lisible des expressions cron les plus courantes.
 */
export function describeCron(expression: string): string {
  const [minute, hour, day, month, weekday] = expression.trim().split(/\s+/)
  const time = `${pad(hour ?? '')}:${pad(minute ?? '')}`
  if (!isNumber(minute ?? '') || month !== '*') return TEXT.cron.custom
  if (hour === '*' && day === '*' && weekday === '*') return TEXT.cron.hourly(minute)
  if (!isNumber(hour ?? '')) return TEXT.cron.custom
  if (day === '*' && weekday === '*') return TEXT.cron.daily(time)
  if (day === '*' && isNumber(weekday ?? '')) {
    const name = TEXT.weekdays[Number(weekday) % 7]
    return TEXT.cron.weekly(name, time)
  }
  if (isNumber(day ?? '') && weekday === '*') return TEXT.cron.monthly(day, time)
  return TEXT.cron.custom
}

const channel = (id: string | null) => (id ? `<#${id}>` : TEXT.none)
const list = (values: string[]) => (values.length ? values.join(', ') : TEXT.none)

/**
 * Valeur d'un réglage telle qu'affichée dans Discord.
 */
function display<K extends SettingKey>(key: K, value: BotSettings[K]): string {
  const v = value as BotSettings[SettingKey]
  switch (key) {
    case 'channels': {
      const c = v as BotSettings['channels']
      return (Object.keys(TEXT.channels) as (keyof typeof TEXT.channels)[])
        .map((k) => `${TEXT.channels[k]} : ${channel(c[k])}`)
        .join('\n')
    }
    case 'actorRoleId':
      return v ? `<@&${v as string}>` : TEXT.adminsOnly
    case 'alertThreshold':
      return formatEuro(v as number)
    case 'savingsAccounts':
    case 'bankRawPrefixes':
      return list(v as string[])
    case 'checkingAccount':
      return (v as string | null) ?? TEXT.none
    case 'consentExpires':
      return (v as string | null) ?? TEXT.noReminder
    case 'ruleGroups': {
      const g = v as BotSettings['ruleGroups']
      return (Object.keys(TEXT.ruleGroups) as (keyof typeof TEXT.ruleGroups)[])
        .map((k) => `${TEXT.ruleGroups[k]} : ${g[k]}`)
        .join('\n')
    }
    case 'schedule': {
      const s = v as BotSettings['schedule']
      return (Object.keys(TEXT.tasks) as ScheduledTask[])
        .map((t) => `${TEXT.tasks[t]} : ${describeCron(s[t])} (\`${s[t]}\`)`)
        .join('\n')
    }
    default:
      return String(v)
  }
}

function field(name: string, value: string, inline = false): EmbedField {
  return { name, value: truncate(value || TEXT.none, LIMITS.fieldValue), inline }
}

function overview(settings: BotSettings): InteractionResult {
  const keys: SettingKey[] = [
    'channels',
    'actorRoleId',
    'alertThreshold',
    'currency',
    'locale',
    'savingsAccounts',
    'checkingAccount',
    'consentExpires',
    'ruleGroups',
    'schedule',
    'bankRawPrefixes',
  ]
  const inline = new Set<SettingKey>(['alertThreshold', 'currency', 'locale'])
  return embedsReply([
    {
      title: TEXT.overviewTitle,
      color: Colors.info,
      fields: keys.map((k) => field(TEXT.labels[k], display(k, settings[k]), inline.has(k))),
    },
  ])
}

/* ------------------------------------------------------------------ */
/* Enregistrement                                                       */
/* ------------------------------------------------------------------ */

/**
 * Enregistre un réglage complet et répond avec l'ancienne et la nouvelle valeur.
 */
async function save<K extends SettingKey>(
  ctx: CommandContext,
  key: K,
  value: BotSettings[K]
): Promise<InteractionResult> {
  const settings = await app.container.make(SettingsService)
  const before = await settings.get(key)
  const after = await settings.set(key, value, ctx.user.id)
  if (key === 'schedule') await registerSchedules(after as BotSettings['schedule'])
  return embedsReply([
    {
      title: TEXT.savedTitle,
      description: TEXT.labels[key],
      color: Colors.success,
      fields: [
        field(TEXT.oldValue, display(key, before)),
        field(TEXT.newValue, display(key, after)),
      ],
    },
  ])
}

/* ------------------------------------------------------------------ */
/* Sous-commandes                                                       */
/* ------------------------------------------------------------------ */

const text = (value: string | number | undefined) =>
  typeof value === 'string' ? value.trim() : value === undefined ? '' : String(value)

async function findAssetAccount(name: string): Promise<string | null> {
  const catalog = await app.container.make(FireflyCatalog)
  const wanted = name.toLowerCase()
  return (await catalog.assetAccounts()).find((a) => a.name.toLowerCase() === wanted)?.name ?? null
}

async function current<K extends SettingKey>(key: K): Promise<BotSettings[K]> {
  return (await app.container.make(SettingsService)).get(key)
}

/** Ajoute, retire ou vide une liste de textes (comparaison insensible à la casse). */
function editList(
  values: string[],
  action: string,
  item: string,
  reset: string[] = []
): string[] | string {
  const lower = item.toLowerCase()
  switch (action) {
    case TEXT.actions.add:
      return values.some((v) => v.toLowerCase() === lower) ? values : [...values, item]
    case TEXT.actions.remove: {
      const kept = values.filter((v) => v.toLowerCase() !== lower)
      return kept.length === values.length ? TEXT.notInList(item) : kept
    }
    case TEXT.actions.clear:
      return []
    case TEXT.actions.reset:
      return [...reset]
  }
  return TEXT.unknownSubcommand
}

type Handler = (ctx: CommandContext) => Promise<InteractionResult>

const subcommandHandlers: Record<string, Handler> = {
  async 'voir'() {
    return overview(await (await app.container.make(SettingsService)).all())
  },

  async 'salon'(ctx) {
    const type = text(ctx.options.type) as keyof BotSettings['channels']
    const channels = { ...(await current('channels')), [type]: text(ctx.options.salon) || null }
    return save(ctx, 'channels', channels)
  },

  async 'role'(ctx) {
    return save(ctx, 'actorRoleId', text(ctx.options.role) || null)
  },

  async 'seuil'(ctx) {
    return save(ctx, 'alertThreshold', Number(ctx.options.montant))
  },

  async 'langue'(ctx) {
    return save(ctx, 'locale', text(ctx.options.langue) as BotSettings['locale'])
  },

  async 'devise'(ctx) {
    return save(ctx, 'currency', text(ctx.options.devise).toUpperCase())
  },

  async 'epargne'(ctx) {
    const action = text(ctx.options.action)
    let account = text(ctx.options.compte)
    if (action !== TEXT.actions.clear && !account) return warningReply(TEXT.accountRequired)
    if (action === TEXT.actions.add) {
      const found = await findAssetAccount(account)
      if (!found) return warningReply(TEXT.accountNotFound(account))
      account = found
    }
    const updated = editList(await current('savingsAccounts'), action, account)
    if (typeof updated === 'string') return warningReply(updated)
    return save(ctx, 'savingsAccounts', updated)
  },

  async 'compte-courant'(ctx) {
    const account = text(ctx.options.compte)
    if (!account) return warningReply(TEXT.accountRequired)
    const found = await findAssetAccount(account)
    if (!found) return warningReply(TEXT.accountNotFound(account))
    return save(ctx, 'checkingAccount', found)
  },

  async 'consentement'(ctx) {
    if (ctx.options.aucun === 'true') return save(ctx, 'consentExpires', null)
    const date = text(ctx.options.date)
    if (!date) return warningReply(TEXT.consentRequired)
    return save(ctx, 'consentExpires', date)
  },

  async 'groupes'(ctx) {
    const type = text(ctx.options.type) as keyof BotSettings['ruleGroups']
    const groups = { ...(await current('ruleGroups')), [type]: text(ctx.options.nom) }
    return save(ctx, 'ruleGroups', groups)
  },

  async 'horaire'(ctx) {
    const task = text(ctx.options.tache) as ScheduledTask
    const cron = text(ctx.options.cron).replace(/\s+/g, ' ')
    if (!isValidCron(cron)) return warningReply(TEXT.invalidCron(cron))
    const schedule = { ...(await current('schedule')), [task]: cron }
    return save(ctx, 'schedule', schedule)
  },

  async 'prefixes'(ctx) {
    const action = text(ctx.options.action)
    const prefix = text(ctx.options.prefixe)
    if (action !== TEXT.actions.reset && !prefix) return warningReply(TEXT.prefixRequired)
    const updated = editList(
      await current('bankRawPrefixes'),
      action,
      prefix,
      DEFAULT_SETTINGS.bankRawPrefixes
    )
    if (typeof updated === 'string') return warningReply(updated)
    return save(ctx, 'bankRawPrefixes', updated)
  },
}

/* ------------------------------------------------------------------ */
/* Définition                                                           */
/* ------------------------------------------------------------------ */

const choices = (entries: Record<string, string>) =>
  Object.entries(entries).map(([value, name]) => ({ name, value }))

const accountOption = {
  name: 'compte',
  description: TEXT.options.compte,
  type: 'string',
  autocomplete: true,
} as const

export const commands: SlashCommand[] = [
  {
    name: 'config',
    description: TEXT.commandDescription,
    access: 'admin',
    ephemeral: true,
    subcommands: [
      { name: 'voir', description: TEXT.subcommands.voir },
      {
        name: 'salon',
        description: TEXT.subcommands.salon,
        options: [
          {
            name: 'type',
            description: TEXT.options.type,
            type: 'string',
            required: true,
            choices: choices(TEXT.channels),
          },
          { name: 'salon', description: TEXT.options.salon, type: 'channel', required: true },
        ],
      },
      {
        name: 'role',
        description: TEXT.subcommands.role,
        options: [{ name: 'role', description: TEXT.options.role, type: 'role' }],
      },
      {
        name: 'seuil',
        description: TEXT.subcommands.seuil,
        options: [
          {
            name: 'montant',
            description: TEXT.options.montant,
            type: 'number',
            required: true,
            minValue: 0.01,
          },
        ],
      },
      {
        name: 'langue',
        description: TEXT.subcommands.langue,
        options: [
          {
            name: 'langue',
            description: TEXT.options.langue,
            type: 'string',
            required: true,
            choices: [
              { name: 'Français', value: 'fr' },
              { name: 'English', value: 'en' },
            ],
          },
        ],
      },
      {
        name: 'devise',
        description: TEXT.subcommands.devise,
        options: [
          {
            name: 'devise',
            description: TEXT.options.devise,
            type: 'string',
            required: true,
            maxLength: 3,
          },
        ],
      },
      {
        name: 'epargne',
        description: TEXT.subcommands.epargne,
        options: [
          {
            name: 'action',
            description: TEXT.options.action,
            type: 'string',
            required: true,
            choices: [TEXT.actions.add, TEXT.actions.remove, TEXT.actions.clear].map((a) => ({
              name: a,
              value: a,
            })),
          },
          accountOption,
        ],
      },
      {
        name: 'compte-courant',
        description: TEXT.subcommands.compteCourant,
        options: [{ ...accountOption, required: true }],
      },
      {
        name: 'consentement',
        description: TEXT.subcommands.consentement,
        options: [
          { name: 'date', description: TEXT.options.date, type: 'string', maxLength: 10 },
          { name: 'aucun', description: TEXT.options.aucun, type: 'boolean' },
        ],
      },
      {
        name: 'groupes',
        description: TEXT.subcommands.groupes,
        options: [
          {
            name: 'type',
            description: TEXT.options.groupe,
            type: 'string',
            required: true,
            choices: choices(TEXT.ruleGroups),
          },
          {
            name: 'nom',
            description: TEXT.options.nom,
            type: 'string',
            required: true,
            maxLength: 100,
          },
        ],
      },
      {
        name: 'horaire',
        description: TEXT.subcommands.horaire,
        options: [
          {
            name: 'tache',
            description: TEXT.options.tache,
            type: 'string',
            required: true,
            choices: choices(TEXT.tasks),
          },
          {
            name: 'cron',
            description: TEXT.options.cron,
            type: 'string',
            required: true,
            maxLength: 100,
          },
        ],
      },
      {
        name: 'prefixes',
        description: TEXT.subcommands.prefixes,
        options: [
          {
            name: 'action',
            description: TEXT.options.action,
            type: 'string',
            required: true,
            choices: [TEXT.actions.add, TEXT.actions.remove, TEXT.actions.reset].map((a) => ({
              name: a,
              value: a,
            })),
          },
          { name: 'prefixe', description: TEXT.options.prefixe, type: 'string', maxLength: 100 },
        ],
      },
    ],

    async autocomplete(option, value) {
      if (option !== 'compte') return []
      try {
        const catalog = await app.container.make(FireflyCatalog)
        const accounts = await catalog.assetAccounts()
        return filterChoices(
          accounts.map((a) => ({ name: a.name, value: a.name })),
          value
        )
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
        if (error instanceof InvalidSettingError) return warningReply(error.message)
        throw error
      }
    },
  },
]
