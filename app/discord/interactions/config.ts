import app from '@adonisjs/core/services/app'
import botConfig from '#config/bot'
import { SettingsService } from '#services/settings_service'
import { FireflyCatalog } from '#services/firefly_catalog'
import { registerSchedules } from '#services/schedules'
import { AiClient } from '#services/ai/ai_client'
import {
  AI_MODELS,
  AI_USAGES,
  DEFAULT_SETTINGS,
  InvalidSettingError,
  LOCALES,
  SCHEDULED_TASKS,
  isValidCron,
  type AiModel,
  type AiUsage,
  type BotSettings,
  type ScheduledTask,
  type SettingKey,
} from '#settings/schema'
import { translator, type Translator } from '#lib/i18n'
import { Colors, type EmbedField, type InteractionResult } from '#types/messages'
import { LIMITS, embedsReply, filterChoices, truncate, warningReply } from '#discord/replies'
import type { CommandContext, SlashCommand } from '#discord/types'

/*
 * Textes : `config.*` (réponses) et `commands.config.*` (définition de la
 * commande) dans resources/lang/<langue>/.
 */

/** Valeurs (internes) de l'option `action` ; libellés traduits dans commands.json. */
const ACTIONS = {
  add: 'add',
  remove: 'remove',
  clear: 'clear',
  reset: 'reset',
} as const

const CHANNEL_KEYS = ['finances', 'reports', 'logs'] as const
const RULE_GROUP_KEYS = ['labels', 'budgets', 'categories'] as const
/** Ordre du récapitulatif `/config show`. */
const OVERVIEW_KEYS: SettingKey[] = [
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
const INLINE_KEYS = new Set<SettingKey>(['alertThreshold', 'currency', 'locale'])
/** 1er janvier 2023 : un dimanche (jour 0 du cron). */
const FIRST_SUNDAY = Date.UTC(2023, 0, 1)
const DAY_MS = 24 * 60 * 60 * 1000

/* ------------------------------------------------------------------ */
/* Affichage                                                            */
/* ------------------------------------------------------------------ */

const pad = (value: string) => value.padStart(2, '0')
const MICRO_USD = 1_000_000

/** Montant en dollars US (facturation Anthropic), quelle que soit la devise du bot. */
function usd(amount: number, tr: Translator): string {
  return tr.i18n.formatCurrency(amount, { currency: 'USD' }).replace(/\s/g, ' ')
}

/**
 * Réglages IA : un usage par ligne, puis plafond et seuils des anomalies.
 */
function describeAi(ai: BotSettings['ai'], tr: Translator): string {
  const usages = AI_USAGES.map((u) =>
    tr.t('config.ai.usageLine', {
      icon: ai.enabled[u] ? '✅' : '⛔',
      usage: tr.t(`config.ai.usages.${u}`),
      model: tr.t(`config.ai.models.${ai.models[u]}`),
    })
  )
  return [
    ...usages,
    tr.t('config.ai.budgetLine', { budget: usd(ai.monthlyBudgetUsd, tr) }),
    tr.t('config.ai.anomaliesLine', {
      multiplier: tr.i18n.formatNumber(ai.anomalyMultiplier),
      window: ai.duplicateWindowDays,
    }),
  ].join('\n')
}
const isNumber = (part: string) => /^\d+$/.test(part)

function weekdayName(day: number, tr: Translator): string {
  return tr.i18n.formatDate(new Date(FIRST_SUNDAY + (day % 7) * DAY_MS), {
    weekday: 'long',
    timeZone: 'UTC',
  })
}

/**
 * Description lisible des expressions cron les plus courantes.
 */
export function describeCron(expression: string, tr: Translator): string {
  const [minute, hour, day, month, weekday] = expression.trim().split(/\s+/)
  const time = `${pad(hour ?? '')}:${pad(minute ?? '')}`
  const custom = tr.t('config.cron.custom')
  if (!isNumber(minute ?? '') || month !== '*') return custom
  if (hour === '*' && day === '*' && weekday === '*') return tr.t('config.cron.hourly', { minute })
  if (!isNumber(hour ?? '')) return custom
  if (day === '*' && weekday === '*') return tr.t('config.cron.daily', { time })
  if (day === '*' && isNumber(weekday ?? '')) {
    return tr.t('config.cron.weekly', { day: weekdayName(Number(weekday), tr), time })
  }
  if (isNumber(day ?? '') && weekday === '*') return tr.t('config.cron.monthly', { day, time })
  return custom
}

/**
 * Valeur d'un réglage telle qu'affichée dans Discord.
 */
function display<K extends SettingKey>(key: K, value: BotSettings[K], tr: Translator): string {
  const v = value as BotSettings[SettingKey]
  const none = tr.t('config.none')
  const channel = (id: string | null) => (id ? `<#${id}>` : none)
  const list = (values: string[]) => (values.length ? values.join(', ') : none)
  switch (key) {
    case 'channels': {
      const c = v as BotSettings['channels']
      return CHANNEL_KEYS.map((k) => `${tr.t(`config.channels.${k}`)} : ${channel(c[k])}`).join(
        '\n'
      )
    }
    case 'actorRoleId':
      return v ? `<@&${v as string}>` : tr.t('config.adminsOnly')
    case 'alertThreshold':
      return tr.money(v as number)
    case 'savingsAccounts':
    case 'bankRawPrefixes':
      return list(v as string[])
    case 'checkingAccount':
      return (v as string | null) ?? none
    case 'consentExpires':
      return (v as string | null) ?? tr.t('config.noReminder')
    case 'ruleGroups': {
      const g = v as BotSettings['ruleGroups']
      return RULE_GROUP_KEYS.map((k) => `${tr.t(`config.ruleGroups.${k}`)} : ${g[k]}`).join('\n')
    }
    case 'schedule': {
      const s = v as BotSettings['schedule']
      return SCHEDULED_TASKS.map(
        (t) => `${tr.t(`config.tasks.${t}`)} : ${describeCron(s[t], tr)} (\`${s[t]}\`)`
      ).join('\n')
    }
    case 'ai':
      return describeAi(v as BotSettings['ai'], tr)
    default:
      return String(v)
  }
}

function field(name: string, value: string, tr: Translator, inline = false): EmbedField {
  return { name, value: truncate(value || tr.t('config.none'), LIMITS.fieldValue), inline }
}

function overview(settings: BotSettings, tr: Translator): InteractionResult {
  return embedsReply([
    {
      title: tr.t('config.overviewTitle'),
      color: Colors.info,
      fields: OVERVIEW_KEYS.map((k) =>
        field(tr.t(`config.labels.${k}`), display(k, settings[k], tr), tr, INLINE_KEYS.has(k))
      ),
    },
  ])
}

/**
 * Erreur de validation d'un réglage, traduite (`config.errors.<code>`).
 */
function invalidSetting(error: InvalidSettingError, tr: Translator): string {
  return tr.t('config.errors.invalid', {
    label: tr.t(`config.labels.${error.key}`),
    reason: tr.t(`config.errors.${error.code}`, error.params),
  })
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
  if (key === 'schedule') {
    try {
      await registerSchedules(after as BotSettings['schedule'])
    } catch (error) {
      // Planning refusé : on remet l'ancien horaire pour ne rien laisser d'incohérent.
      await settings.set(key, before, ctx.user.id)
      await registerSchedules(before as BotSettings['schedule']).catch(() => {})
      throw error
    }
  }
  // Relu après l'enregistrement : `/config language` répond déjà dans la nouvelle langue.
  const tr = await translator()
  return embedsReply([
    {
      title: tr.t('config.savedTitle'),
      description: tr.t(`config.labels.${key}`),
      color: Colors.success,
      fields: [
        field(tr.t('config.oldValue'), display(key, before, tr), tr),
        field(tr.t('config.newValue'), display(key, after, tr), tr),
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

/**
 * Ajoute, retire ou vide une liste de textes (comparaison insensible à la casse).
 * Renvoie le message d'erreur traduit en cas de refus.
 */
function editList(
  values: string[],
  action: string,
  item: string,
  tr: Translator,
  reset: string[] = []
): string[] | string {
  const lower = item.toLowerCase()
  switch (action) {
    case ACTIONS.add:
      return values.some((v) => v.toLowerCase() === lower) ? values : [...values, item]
    case ACTIONS.remove: {
      const kept = values.filter((v) => v.toLowerCase() !== lower)
      return kept.length === values.length ? tr.t('config.notInList', { value: item }) : kept
    }
    case ACTIONS.clear:
      return []
    case ACTIONS.reset:
      return [...reset]
  }
  return tr.t('config.unknownSubcommand')
}

type Handler = (ctx: CommandContext, tr: Translator) => Promise<InteractionResult>

const subcommandHandlers: Record<string, Handler> = {
  async 'show'(_ctx, tr) {
    return overview(await (await app.container.make(SettingsService)).all(), tr)
  },

  async 'channel'(ctx) {
    const type = text(ctx.options.type) as keyof BotSettings['channels']
    const channels = { ...(await current('channels')), [type]: text(ctx.options.channel) || null }
    return save(ctx, 'channels', channels)
  },

  async 'role'(ctx) {
    const roleId = text(ctx.options.role) || null
    // @everyone a l'identifiant du serveur : tous les membres pourraient agir.
    if (roleId === botConfig.guildId) throw new InvalidSettingError('actorRoleId', 'everyone')
    return save(ctx, 'actorRoleId', roleId)
  },

  async 'threshold'(ctx) {
    return save(ctx, 'alertThreshold', Number(ctx.options.amount))
  },

  async 'language'(ctx) {
    return save(ctx, 'locale', text(ctx.options.language) as BotSettings['locale'])
  },

  async 'currency'(ctx) {
    return save(ctx, 'currency', text(ctx.options.currency).toUpperCase())
  },

  async 'savings'(ctx, tr) {
    const action = text(ctx.options.action)
    let account = text(ctx.options.account)
    if (action !== ACTIONS.clear && !account) return warningReply(tr.t('config.accountRequired'))
    if (action === ACTIONS.add) {
      const found = await findAssetAccount(account)
      if (!found) return warningReply(tr.t('config.accountNotFound', { name: account }))
      account = found
    }
    const updated = editList(await current('savingsAccounts'), action, account, tr)
    if (typeof updated === 'string') return warningReply(updated)
    return save(ctx, 'savingsAccounts', updated)
  },

  async 'checking-account'(ctx, tr) {
    const account = text(ctx.options.account)
    if (!account) return warningReply(tr.t('config.accountRequired'))
    const found = await findAssetAccount(account)
    if (!found) return warningReply(tr.t('config.accountNotFound', { name: account }))
    return save(ctx, 'checkingAccount', found)
  },

  async 'consent'(ctx, tr) {
    if (ctx.options.none === 'true') return save(ctx, 'consentExpires', null)
    const date = text(ctx.options.date)
    if (!date) return warningReply(tr.t('config.consentRequired'))
    return save(ctx, 'consentExpires', date)
  },

  async 'groups'(ctx) {
    const type = text(ctx.options.type) as keyof BotSettings['ruleGroups']
    const groups = { ...(await current('ruleGroups')), [type]: text(ctx.options.name) }
    return save(ctx, 'ruleGroups', groups)
  },

  async 'schedule'(ctx, tr) {
    const task = text(ctx.options.task) as ScheduledTask
    const cron = text(ctx.options.cron).replace(/\s+/g, ' ')
    if (!isValidCron(cron)) return warningReply(tr.t('config.invalidCron', { cron }))
    const schedule = { ...(await current('schedule')), [task]: cron }
    return save(ctx, 'schedule', schedule)
  },

  async 'prefixes'(ctx, tr) {
    const action = text(ctx.options.action)
    const prefix = text(ctx.options.prefix)
    if (action !== ACTIONS.reset && !prefix) return warningReply(tr.t('config.prefixRequired'))
    const updated = editList(
      await current('bankRawPrefixes'),
      action,
      prefix,
      tr,
      DEFAULT_SETTINGS.bankRawPrefixes
    )
    if (typeof updated === 'string') return warningReply(updated)
    return save(ctx, 'bankRawPrefixes', updated)
  },

  async 'ai-show'(_ctx, tr) {
    const ai = await current('ai')
    const client = await app.container.make(AiClient)
    const spent = (await client.monthSpendMicroUsd()) / MICRO_USD
    const breakdown = await client.monthBreakdown()
    return embedsReply([
      {
        title: tr.t('config.ai.title'),
        color: Colors.info,
        fields: [
          field(
            tr.t('config.ai.status'),
            tr.t(client.isConfigured ? 'config.ai.configured' : 'config.ai.notConfigured'),
            tr
          ),
          field(
            tr.t('config.ai.spent'),
            tr.t('config.ai.spentValue', {
              spent: usd(spent, tr),
              budget: usd(ai.monthlyBudgetUsd, tr),
            }),
            tr
          ),
          ...(breakdown.length
            ? [
                field(
                  tr.t('config.ai.breakdown'),
                  breakdown
                    .map((b) =>
                      tr.t('config.ai.breakdownLine', {
                        usage: tr.t(`config.ai.usages.${b.usage}`),
                        calls: b.calls,
                        cost: usd(b.costMicroUsd / MICRO_USD, tr),
                        cache: tr.percent(b.cacheReadShare),
                      })
                    )
                    .join('\n'),
                  tr
                ),
              ]
            : []),
          field(tr.t('config.labels.ai'), describeAi(ai, tr), tr),
        ],
      },
    ])
  },

  async 'ai-usage'(ctx) {
    const usage = text(ctx.options.usage) as AiUsage
    const model = text(ctx.options.model) as AiModel | ''
    const ai = await current('ai')
    return save(ctx, 'ai', {
      ...ai,
      enabled: { ...ai.enabled, [usage]: ctx.options.enabled === 'true' },
      models: model ? { ...ai.models, [usage]: model } : ai.models,
    })
  },

  async 'ai-budget'(ctx) {
    return save(ctx, 'ai', {
      ...(await current('ai')),
      monthlyBudgetUsd: Number(ctx.options.amount),
    })
  },

  async 'ai-anomalies'(ctx) {
    return save(ctx, 'ai', {
      ...(await current('ai')),
      anomalyMultiplier: Number(ctx.options.multiplier),
      duplicateWindowDays: Number(ctx.options.window),
    })
  },
}

/* ------------------------------------------------------------------ */
/* Définition                                                           */
/* ------------------------------------------------------------------ */

/** Choix dont le libellé est traduit dans commands.json (`….choices.<valeur>`). */
const choices = (values: readonly string[]) => values.map((value) => ({ name: value, value }))

const accountOption = { name: 'account', type: 'string', autocomplete: true } as const

export const commands: SlashCommand[] = [
  {
    name: 'config',
    access: 'admin',
    ephemeral: true,
    subcommands: [
      { name: 'show' },
      {
        name: 'channel',
        options: [
          { name: 'type', type: 'string', required: true, choices: choices(CHANNEL_KEYS) },
          { name: 'channel', type: 'channel', required: true },
        ],
      },
      { name: 'role', options: [{ name: 'role', type: 'role' }] },
      {
        name: 'threshold',
        options: [{ name: 'amount', type: 'number', required: true, minValue: 0.01 }],
      },
      {
        name: 'language',
        options: [{ name: 'language', type: 'string', required: true, choices: choices(LOCALES) }],
      },
      {
        name: 'currency',
        options: [{ name: 'currency', type: 'string', required: true, maxLength: 3 }],
      },
      {
        name: 'savings',
        options: [
          {
            name: 'action',
            type: 'string',
            required: true,
            choices: choices([ACTIONS.add, ACTIONS.remove, ACTIONS.clear]),
          },
          accountOption,
        ],
      },
      { name: 'checking-account', options: [{ ...accountOption, required: true }] },
      {
        name: 'consent',
        options: [
          { name: 'date', type: 'string', maxLength: 10 },
          { name: 'none', type: 'boolean' },
        ],
      },
      {
        name: 'groups',
        options: [
          { name: 'type', type: 'string', required: true, choices: choices(RULE_GROUP_KEYS) },
          { name: 'name', type: 'string', required: true, maxLength: 100 },
        ],
      },
      {
        name: 'schedule',
        options: [
          { name: 'task', type: 'string', required: true, choices: choices(SCHEDULED_TASKS) },
          { name: 'cron', type: 'string', required: true, maxLength: 100 },
        ],
      },
      {
        name: 'prefixes',
        options: [
          {
            name: 'action',
            type: 'string',
            required: true,
            choices: choices([ACTIONS.add, ACTIONS.remove, ACTIONS.reset]),
          },
          { name: 'prefix', type: 'string', maxLength: 100 },
        ],
      },
      { name: 'ai-show' },
      {
        name: 'ai-usage',
        options: [
          { name: 'usage', type: 'string', required: true, choices: choices(AI_USAGES) },
          { name: 'enabled', type: 'boolean', required: true },
          { name: 'model', type: 'string', choices: choices(AI_MODELS) },
        ],
      },
      {
        name: 'ai-budget',
        options: [{ name: 'amount', type: 'number', required: true, minValue: 0 }],
      },
      {
        name: 'ai-anomalies',
        options: [
          { name: 'multiplier', type: 'number', required: true, minValue: 1 },
          { name: 'window', type: 'integer', required: true, minValue: 0 },
        ],
      },
    ],

    async autocomplete(option, value) {
      if (option !== 'account') return []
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
      const tr = await translator()
      const handler = ctx.subcommand ? subcommandHandlers[ctx.subcommand] : undefined
      if (!handler) return warningReply(tr.t('config.unknownSubcommand'))
      try {
        return await handler(ctx, tr)
      } catch (error) {
        if (error instanceof InvalidSettingError) return warningReply(invalidSetting(error, tr))
        throw error
      }
    },
  },
]
