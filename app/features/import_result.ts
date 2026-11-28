import { clip } from '#lib/format'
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
  build(outcome: ImportOutcome): OutgoingMessage | null {
    if (outcome.errors || !outcome.done) {
      const details = outcome.errors || 'Aucun détail (l’importeur n’a pas terminé).'
      return {
        channel: 'logs',
        embeds: [
          {
            title: '❌ Import Firefly KO',
            description: `\`\`\`\n${clip(details, 1500)}\n\`\`\``,
            color: Colors.error,
            fields: [
              { name: 'Créées', value: String(outcome.created), inline: true },
              { name: 'Doublons', value: String(outcome.duplicates), inline: true },
              { name: 'Code de sortie', value: String(outcome.exitCode), inline: true },
            ],
            footer: 'Journal complet : /var/log/firefly-import.log',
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
          title: `📥 Firefly : ${outcome.created} nouvelle(s) transaction(s)`,
          description: `${outcome.duplicates} doublon(s) ignoré(s)`,
          color: Colors.info,
          timestamp: new Date().toISOString(),
        },
      ],
    }
  }
}
