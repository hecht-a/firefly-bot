import { DateTime } from 'luxon'
import { inject } from '@adonisjs/core'
import { Job } from '@adonisjs/queue'
import type { JobOptions } from '@adonisjs/queue/types'
import ManualImportService from '#features/manual_import'
import ManualImport from '#models/manual_import'
import { ErrorReporter } from '#services/error_reporter'

interface Payload {
  importId: number
}

/**
 * Import forcé, exécuté par le worker. Jamais rejoué automatiquement :
 * chaque tentative consomme un accès bancaire (PSD2).
 */
@inject()
export default class ManualImportJob extends Job<Payload> {
  static options: JobOptions = {
    name: 'ManualImport',
    maxRetries: 0,
    timeout: '20m',
    removeOnComplete: true,
    removeOnFail: { age: '7d' },
  }

  constructor(
    private readonly service: ManualImportService,
    private readonly reporter: ErrorReporter
  ) {
    super()
  }

  async execute() {
    await this.service.execute(this.payload.importId)
  }

  async failed(error: Error) {
    await ManualImport.query()
      .where('id', this.payload.importId)
      .where('status', 'running')
      .update({ status: 'failed', error: error.message, finished_at: DateTime.now().toSQL() })
    await this.reporter.report('Import forcé', error)
  }
}
