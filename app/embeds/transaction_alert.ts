import { transactionUrl } from '#config/bot'
import { customId } from '#discord/types'
import { clip, formatDate, formatEuro } from '#lib/format'
import type { NamedRef } from '#services/firefly_catalog'
import type { Transaction } from '#types/firefly'
import { Colors, type ComponentRow, type Embed, type Message } from '#types/messages'

/**
 * Builders des embeds F1 (alerte nouvelle transaction).
 *
 * Les `customId` portent l'ID du journal : un clic reste traitable après un
 * redémarrage, sans état en mémoire.
 */

export type AlertReason = 'no_budget' | 'raw_label'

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

function actionRows(
  transaction: Transaction,
  budgets: NamedRef[],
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
  budgets: NamedRef[],
  reasons: AlertReason[]
): Message {
  const embed = baseEmbed(transaction, Colors.pending)
  embed.description = `À trier : ${reasons.map((r) => REASON_LABELS[r]).join(', ')}.`
  return {
    embeds: [embed],
    components: actionRows(transaction, budgets, { disabled: false }),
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
  budgets: NamedRef[],
  resolution: string,
  userMention: string,
  tone: 'success' | 'neutral'
): Message {
  const embed = baseEmbed(transaction, tone === 'success' ? Colors.success : Colors.neutral)
  embed.description = `✅ ${resolution} · par ${userMention}`
  return {
    embeds: [embed],
    components: actionRows(transaction, budgets, {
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
