import { clip } from '#lib/format'
import type { Translator } from '#lib/i18n'
import { Colors, type OutgoingMessage } from '#types/messages'

export interface ImportOutcome {
  created: number
  duplicates: number
  exitCode: number
  done: boolean
  errors: string
}

/**
 * F7 — résultat de l'import du soir, dans #firefly-logs (notification
 * technique). Reprend la logique de `firefly-import.sh` : échec si erreurs
 * réelles ou si l'importeur n'a pas affiché « Done! » ; rien si aucune création.
 */
export default class ImportResult {
  /** Message à poster, ou `null` s'il n'y a rien à signaler. */
  build(outcome: ImportOutcome, tr: Translator): OutgoingMessage | null {
    if (outcome.errors || !outcome.done) {
      const details = outcome.errors || tr.t('imports.nightly.noDetails')
      return {
        channel: 'logs',
        embeds: [
          {
            title: tr.t('imports.nightly.failedTitle'),
            description: `\`\`\`\n${clip(details, 1500)}\n\`\`\``,
            color: Colors.error,
            fields: [
              {
                name: tr.t('imports.nightly.created'),
                value: String(outcome.created),
                inline: true,
              },
              {
                name: tr.t('imports.nightly.duplicates'),
                value: String(outcome.duplicates),
                inline: true,
              },
              {
                name: tr.t('imports.nightly.exitCode'),
                value: String(outcome.exitCode),
                inline: true,
              },
            ],
            footer: tr.t('imports.nightly.footer'),
            timestamp: new Date().toISOString(),
          },
        ],
      }
    }

    if (outcome.created <= 0) return null

    return {
      channel: 'logs',
      embeds: [
        {
          title: tr.t('imports.nightly.successTitle', { count: outcome.created }),
          description: tr.t('imports.nightly.successDescription', { count: outcome.duplicates }),
          color: Colors.info,
          timestamp: new Date().toISOString(),
        },
      ],
    }
  }
}
