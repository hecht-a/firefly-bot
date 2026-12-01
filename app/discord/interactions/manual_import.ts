import app from '@adonisjs/core/services/app'
import botConfig from '#config/bot'
import ManualImportService, { ephemeral } from '#features/manual_import'
import ManualImportJob from '#jobs/manual_import_job'
import ManualImport from '#models/manual_import'
import { SettingsService } from '#services/settings_service'
import type { SlashCommand } from '#discord/types'
import { Colors } from '#types/messages'

export const commands: SlashCommand[] = [
  {
    name: 'import',
    description: 'Lance l’import bancaire tout de suite (limité à 2 par jour)',
    ephemeral: true,
    async handle({ user }) {
      if (!ManualImportService.isConfigured()) {
        return ephemeral(
          'Import forcé désactivé : définis IMPORTER_SECRET (et CAN_POST_AUTOIMPORT côté data importer).'
        )
      }
      const service = await app.container.make(ManualImportService)
      const reservation = await service.reserve(user)
      if ('reason' in reservation) return ephemeral(`⏳ ${reservation.reason}`)

      try {
        await ManualImportJob.dispatch({ importId: reservation.id }).run()
      } catch (error) {
        // Créneau rendu : rien n'a été lancé.
        await ManualImport.query().where('id', reservation.id).delete()
        throw error
      }

      const settings = await app.container.make(SettingsService)
      const logsChannel = (await settings.get('channels')).logs
      return ephemeral(
        `📥 Import lancé (${reservation.usedToday}/${botConfig.importer.maxPerDay} aujourd’hui). ` +
          `Résultat dans ${logsChannel ? `<#${logsChannel}>` : '#firefly-logs'} d’ici quelques minutes.`,
        Colors.info
      )
    },
  },
]
