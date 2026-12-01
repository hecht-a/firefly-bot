import app from '@adonisjs/core/services/app'
import botConfig from '#config/bot'
import ManualImportService, { ephemeral } from '#features/manual_import'
import ManualImportJob from '#jobs/manual_import_job'
import ManualImport from '#models/manual_import'
import { SettingsService } from '#services/settings_service'
import type { SlashCommand } from '#discord/types'
import { Colors } from '#types/messages'
import { translator } from '#lib/i18n'

export const commands: SlashCommand[] = [
  {
    name: 'import',
    ephemeral: true,
    async handle({ user }) {
      const tr = await translator()
      if (!ManualImportService.isConfigured()) return ephemeral(tr.t('imports.manual.disabled'))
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
        tr.t('imports.manual.started', {
          used: reservation.usedToday,
          max: botConfig.importer.maxPerDay,
          channel: logsChannel ? `<#${logsChannel}>` : '#firefly-logs',
        }),
        Colors.info
      )
    },
  },
]
