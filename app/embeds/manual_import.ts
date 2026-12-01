import type ManualImport from '#models/manual_import'
import { clip } from '#lib/format'
import type { Translator } from '#lib/i18n'
import { Colors, type OutgoingMessage } from '#types/messages'

/**
 * Résultat d'un import forcé, posté dans #firefly-logs.
 */
export function manualImportResultMessage(row: ManualImport, tr: Translator): OutgoingMessage {
  const by = tr.t('imports.manual.requestedBy', { user: `<@${row.requestedBy}>` })
  const duration = row.finishedAt
    ? tr.t('imports.manual.duration', {
        seconds: Math.max(1, Math.round(row.finishedAt.diff(row.startedAt, 'seconds').seconds)),
      })
    : null
  const footer = [by, duration].filter(Boolean).join(' · ')

  switch (row.status) {
    case 'success': {
      const created = row.createdCount
      const description =
        created === null
          ? tr.t('imports.manual.doneUnknownCount')
          : created === 0
            ? tr.t('imports.manual.doneNothing')
            : tr.t('imports.manual.doneCount', { count: created })
      return {
        channel: 'logs',
        embeds: [
          { title: tr.t('imports.manual.title'), description, color: Colors.success, footer },
        ],
      }
    }
    case 'unknown':
      return {
        channel: 'logs',
        embeds: [
          {
            title: tr.t('imports.manual.unknownTitle'),
            description: tr.t('imports.manual.unknownDescription'),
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
            title: tr.t('imports.manual.failedTitle'),
            description: `\`\`\`\n${clip(row.error ?? tr.t('imports.manual.unknownError'), 1500)}\n\`\`\``,
            color: Colors.danger,
            footer,
          },
        ],
      }
  }
}
