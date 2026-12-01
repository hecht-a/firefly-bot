import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import ImportResult from '#features/import_result'
import Check from '#features/check'
import { Notifier } from '#discord/notifier'
import { translator } from '#lib/i18n'

/**
 * Appelée par `firefly-import.sh` (cron hôte) après l'import du soir.
 * Les erreurs de l'import arrivent sur l'entrée standard.
 */
export default class FireflyImportResult extends BaseCommand {
  static commandName = 'firefly:import-result'
  static description = 'Poste le résultat de l’import bancaire puis lance un passage F1 à F3'
  static options: CommandOptions = { startApp: true }

  @flags.number({ description: 'Transactions créées', default: 0 })
  declare created: number

  @flags.number({ description: 'Doublons ignorés', default: 0 })
  declare duplicates: number

  @flags.number({ flagName: 'exit-code', description: 'Code de sortie de l’importeur', default: 0 })
  declare importerExitCode: number

  @flags.boolean({ description: 'L’importeur a affiché « Done! »', default: false })
  declare done: boolean

  async run() {
    const errors = process.stdin.isTTY ? '' : await readStdin()
    const importResult = await this.app.container.make(ImportResult)
    const notifier = await this.app.container.make(Notifier)
    const message = importResult.build(
      {
        created: this.created,
        duplicates: this.duplicates,
        exitCode: this.importerExitCode,
        done: this.done,
        errors: errors.trim(),
      },
      await translator()
    )
    if (message) await notifier.send(message)

    const check = await this.app.container.make(Check)
    await check.run()
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
}
