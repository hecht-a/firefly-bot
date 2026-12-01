import { transactionUrl } from '#config/bot'
import { customId } from '#discord/types'
import { clip, formatDate, formatEuro } from '#lib/format'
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
}

/** Discord : 25 options par liste ; au plus 2 listes de catégories. */
const MAX_OPTIONS = 25
const MAX_CATEGORY_SELECTS = 2

const REASON_LABELS: Record<AlertReason, string> = {
  no_budget: 'sans budget',
  raw_label: 'libellé brut',
}

function amountOf(transaction: Transaction): number {
  return Math.abs(Number.parseFloat(transaction.amount) || 0)
}

function baseEmbed(transaction: Transaction, color: number): Embed {
  return {
    title: clip(`💸 ${formatEuro(amountOf(transaction))} — ${transaction.description}`, 256),
    url: transactionUrl(transaction.group_id),
    color,
    fields: [
      { name: 'Montant', value: formatEuro(amountOf(transaction)), inline: true },
      { name: 'Date', value: formatDate(transaction.date), inline: true },
      { name: 'Destination', value: transaction.destination_name || '—', inline: true },
      { name: 'Budget actuel', value: transaction.budget_name || 'Aucun', inline: true },
      { name: 'Catégorie', value: transaction.category_name || 'Aucune', inline: true },
      { name: 'Description', value: clip(transaction.description, 1024) },
    ],
    timestamp: transaction.date,
  }
}

function linkRow(transaction: Transaction): ComponentRow {
  return [
    {
      kind: 'link',
      url: transactionUrl(transaction.group_id),
      label: 'Voir dans Firefly',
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
  { budgets, categories }: AlertChoices,
  options: { disabled: boolean; placeholder?: string }
): ComponentRow[] {
  const journalId = transaction.transaction_journal_id
  const rows: ComponentRow[] = []
  // Discord exige entre 1 et 25 options : pas de liste si aucun budget.
  if (budgets.length > 0) {
    rows.push([
      {
        kind: 'select',
        customId: customId('budget', journalId),
        placeholder: options.placeholder ?? 'Choisir un budget',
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
          ? (transaction.category_name ?? 'Sans catégorie')
          : `Choisir une catégorie${label}`,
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
    {
      kind: 'button',
      customId: customId('rule', journalId),
      label: 'Créer une règle',
      style: 'primary',
      emoji: '🪄',
      disabled: options.disabled,
    },
    {
      kind: 'button',
      customId: customId('ignore', journalId),
      label: 'Ignorer',
      style: 'secondary',
      disabled: options.disabled,
    },
    ...linkRow(transaction),
  ])
  return rows
}

/**
 * Alerte à traiter : liste des budgets, Créer une règle, Ignorer.
 */
export function pendingAlert(
  transaction: Transaction,
  choices: AlertChoices,
  reasons: AlertReason[]
): Message {
  const embed = baseEmbed(transaction, Colors.pending)
  embed.description = reasons.length
    ? `À trier : ${reasons.map((r) => REASON_LABELS[r]).join(', ')}.`
    : 'Catégorie enregistrée ; choisis un budget pour terminer.'
  return {
    embeds: [embed],
    components: actionRows(transaction, choices, { disabled: false }),
  }
}

/**
 * Grosse dépense déjà propre : signalement simple, sans liste de budgets.
 */
export function largeExpenseAlert(transaction: Transaction, threshold: number): Message {
  const embed = baseEmbed(transaction, Colors.warning)
  embed.description = `Dépense supérieure au seuil de ${formatEuro(threshold)}.`
  return { embeds: [embed], components: [linkRow(transaction)] }
}

/**
 * Alerte traitée : couleur finale, mention de l'action, composants désactivés.
 */
export function resolvedAlert(
  transaction: Transaction,
  choices: AlertChoices,
  resolution: string,
  userMention: string,
  tone: 'success' | 'neutral'
): Message {
  const embed = baseEmbed(transaction, tone === 'success' ? Colors.success : Colors.neutral)
  embed.description = `✅ ${resolution} · par ${userMention}`
  return {
    embeds: [embed],
    components: actionRows(transaction, choices, {
      disabled: true,
      placeholder: transaction.budget_name ?? 'Traitée',
    }),
  }
}

/**
 * Transaction supprimée dans Firefly entre-temps.
 */
export function deletedAlert(resolution: string, userMention: string): Message {
  return {
    embeds: [
      {
        title: 'Transaction introuvable',
        description: `La transaction n’existe plus dans Firefly.\n${resolution} · par ${userMention}`,
        color: Colors.neutral,
      },
    ],
    components: [],
  }
}
