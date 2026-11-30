import type ManualImport from '#models/manual_import'
import { clip } from '#lib/format'
import { Colors, type OutgoingMessage } from '#types/messages'

/**
 * Résultat d'un import forcé, posté dans #firefly-logs.
 */
export function manualImportResultMessage(row: ManualImport): OutgoingMessage {
  const by = `Lancé par <@${row.requestedBy}>`
  const duration = row.finishedAt
    ? `${Math.max(1, Math.round(row.finishedAt.diff(row.startedAt, 'seconds').seconds))} s`
    : null
  const footer = [by, duration].filter(Boolean).join(' · ')

  switch (row.status) {
    case 'success': {
      const created = row.createdCount
      const description =
        created === null
          ? 'Import terminé. Nombre de nouvelles transactions inconnu (Firefly n’a pas répondu).'
          : created === 0
            ? 'Import terminé : aucune nouvelle transaction.'
            : `Import terminé : **${created}** nouvelle(s) transaction(s). Les alertes suivent dans #finances.`
      return {
        channel: 'logs',
        embeds: [{ title: '📥 Import forcé', description, color: Colors.success, footer }],
      }
    }
    case 'unknown':
      return {
        channel: 'logs',
        embeds: [
          {
            title: '📥 Import forcé : résultat inconnu',
            description: `${row.error ?? ''}\nLes nouvelles transactions arriveront quand même par le webhook.`,
            color: Colors.warning,
            footer,
          },
        ],
      }
    default:
      return {
        channel: 'logs',
        embeds: [
          {
            title: '📥 Import forcé KO',
            description: `\`\`\`\n${clip(row.error ?? 'Erreur inconnue', 1500)}\n\`\`\``,
            color: Colors.danger,
            footer,
          },
        ],
      }
  }
}
