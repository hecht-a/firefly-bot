import { transactionUrl } from '#config/bot'
import { customId } from '#discord/types'
import { clip } from '#lib/format'
import type { Translator } from '#lib/i18n'
import type { NamedRef } from '#services/firefly_catalog'
import { chunk } from '#lib/categories'
import type { Transaction } from '#types/firefly'
import { Colors, type ComponentRow, type Embed, type Message } from '#types/messages'

/**
 * Builders des embeds F1 (alerte nouvelle transaction).
 *
 * Les `customId` portent l'ID du journal : un clic reste traitable après un
 * redémarrage, sans état en mémoire.
 */

export type AlertReason = 'no_budget' | 'raw_label'

/** Choix proposés dans les listes déroulantes d'une alerte. */
export interface AlertChoices {
  budgets: NamedRef[]
  /** Catégories de dépense, déjà triées (par budget). */
  categories: NamedRef[]
  /** Bouton « ✨ Suggérer » : IA configurée et usage `suggestions` activé. */
  suggest?: boolean
}

/** Discord : 25 options par liste ; au plus 2 listes de catégories. */
const MAX_OPTIONS = 25
const MAX_CATEGORY_SELECTS = 2

function amountOf(transaction: Transaction): number {
  return Math.abs(Number.parseFloat(transaction.amount) || 0)
}

function baseEmbed(transaction: Transaction, color: number, tr: Translator): Embed {
  const amount = tr.money(amountOf(transaction))
  return {
    title: clip(`💸 ${amount} — ${transaction.description}`, 256),
    url: transactionUrl(transaction.group_id),
    color,
    fields: [
      { name: tr.t('alerts.fields.amount'), value: amount, inline: true },
      { name: tr.t('alerts.fields.date'), value: tr.date(transaction.date), inline: true },
      {
        name: tr.t('alerts.fields.destination'),
        value: transaction.destination_name || '—',
        inline: true,
      },
      {
        name: tr.t('alerts.fields.budget'),
        value: transaction.budget_name || tr.t('alerts.fields.noBudget'),
        inline: true,
      },
      {
        name: tr.t('alerts.fields.category'),
        value: transaction.category_name || tr.t('alerts.fields.noCategory'),
        inline: true,
      },
      { name: tr.t('alerts.fields.description'), value: clip(transaction.description, 1024) },
    ],
    timestamp: transaction.date,
  }
}

function linkRow(transaction: Transaction, tr: Translator): ComponentRow {
  return [
    {
      kind: 'link',
      url: transactionUrl(transaction.group_id),
      label: tr.t('alerts.buttons.view'),
      emoji: '🔗',
    },
  ]
}

/**
 * Catégories réparties en listes de taille équilibrée (ex. 28 → 14 + 14),
 * pour que chaque liste reste lisible.
 */
export function categorySelects(categories: NamedRef[]): NamedRef[][] {
  const usable = categories.slice(0, MAX_OPTIONS * MAX_CATEGORY_SELECTS)
  if (usable.length === 0) return []
  const parts = Math.ceil(usable.length / MAX_OPTIONS)
  return chunk(usable, Math.ceil(usable.length / parts))
}

function actionRows(
  transaction: Transaction,
  { budgets, categories, suggest }: AlertChoices,
  options: { disabled: boolean; placeholder?: string },
  tr: Translator
): ComponentRow[] {
  const journalId = transaction.transaction_journal_id
  const rows: ComponentRow[] = []
  // Discord exige entre 1 et 25 options : pas de liste si aucun budget.
  if (budgets.length > 0) {
    rows.push([
      {
        kind: 'select',
        customId: customId('budget', journalId),
        placeholder: options.placeholder ?? tr.t('alerts.select.budget'),
        disabled: options.disabled,
        options: budgets.slice(0, 25).map((budget) => ({
          label: budget.name,
          value: budget.id,
          default: options.disabled && budget.id === transaction.budget_id ? true : undefined,
        })),
      },
    ])
  }
  const selects = categorySelects(categories)
  selects.forEach((part, index) => {
    const range = `${part[0].name.charAt(0)}…${part.at(-1)!.name.charAt(0)}`
    const label = selects.length > 1 ? ` (${index + 1}/${selects.length} · ${range})` : ''
    rows.push([
      {
        kind: 'select',
        customId: customId('cat', journalId, index + 1),
        placeholder: options.disabled
          ? (transaction.category_name ?? tr.t('alerts.select.noCategory'))
          : tr.t('alerts.select.category', { part: label }),
        disabled: options.disabled,
        options: part.map((category) => ({
          label: category.name,
          value: category.id,
          default: category.id === transaction.category_id ? true : undefined,
        })),
      },
    ])
  })
  rows.push([
    ...(suggest
      ? [
          {
            kind: 'button' as const,
            customId: customId('suggest', journalId),
            label: tr.t('ai.suggestions.button'),
            style: 'secondary' as const,
            emoji: '✨',
            disabled: options.disabled,
          },
        ]
      : []),
    {
      kind: 'button',
      customId: customId('rule', journalId),
      label: tr.t('alerts.buttons.createRule'),
      style: 'primary',
      emoji: '🪄',
      disabled: options.disabled,
    },
    {
      kind: 'button',
      customId: customId('ignore', journalId),
      label: tr.t('alerts.buttons.ignore'),
      style: 'secondary',
      disabled: options.disabled,
    },
    ...linkRow(transaction, tr),
  ])
  return rows
}

/**
 * Alerte à traiter : liste des budgets, Créer une règle, Ignorer.
 */
export function pendingAlert(
  transaction: Transaction,
  choices: AlertChoices,
  reasons: AlertReason[],
  tr: Translator
): Message {
  const embed = baseEmbed(transaction, Colors.pending, tr)
  embed.description = reasons.length
    ? tr.t('alerts.pending.toSort', {
        reasons: reasons.map((r) => tr.t(`alerts.reasons.${r}`)).join(', '),
      })
    : tr.t('alerts.pending.categorySaved')
  return {
    embeds: [embed],
    components: actionRows(transaction, choices, { disabled: false }, tr),
  }
}

/**
 * Grosse dépense déjà propre : signalement simple, sans liste de budgets.
 */
export function largeExpenseAlert(
  transaction: Transaction,
  threshold: number,
  tr: Translator
): Message {
  const embed = baseEmbed(transaction, Colors.warning, tr)
  embed.description = tr.t('alerts.large', { threshold: tr.money(threshold) })
  return { embeds: [embed], components: [linkRow(transaction, tr)] }
}

/**
 * Alerte traitée : couleur finale, mention de l'action, composants désactivés.
 */
export function resolvedAlert(
  transaction: Transaction,
  choices: AlertChoices,
  resolution: string,
  userMention: string,
  tone: 'success' | 'neutral',
  tr: Translator
): Message {
  const embed = baseEmbed(transaction, tone === 'success' ? Colors.success : Colors.neutral, tr)
  embed.description = tr.t('alerts.resolved', { resolution, user: userMention })
  return {
    embeds: [embed],
    components: actionRows(
      transaction,
      choices,
      { disabled: true, placeholder: transaction.budget_name ?? tr.t('alerts.select.handled') },
      tr
    ),
  }
}

/**
 * Transaction supprimée dans Firefly entre-temps.
 */
export function deletedAlert(resolution: string, userMention: string, tr: Translator): Message {
  return {
    embeds: [
      {
        title: tr.t('alerts.deleted.title'),
        description: tr.t('alerts.deleted.description', { resolution, user: userMention }),
        color: Colors.neutral,
      },
    ],
    components: [],
  }
}
