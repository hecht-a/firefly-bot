import { inject } from '@adonisjs/core'
import { Job, exponentialBackoff } from '@adonisjs/queue'
import type { JobOptions } from '@adonisjs/queue/types'
import TransactionAlerts from '#features/transaction_alerts'
import { ErrorReporter } from '#services/error_reporter'

interface Payload {
  journalId: string
}

/**
 * Analyse d'une transaction reçue par webhook, différée de 30 s pour laisser
 * les règles Firefly s'appliquer. Dédupliquée par ID de journal au dispatch.
 */
@inject()
export default class AnalyzeTransactionJob extends Job<Payload> {
  static options: JobOptions = {
    name: 'AnalyzeTransaction',
    maxRetries: 5,
    retry: { backoff: exponentialBackoff({ baseDelay: '30s', maxDelay: '30m', multiplier: 2 }) },
    timeout: '2m',
    removeOnComplete: true,
    removeOnFail: { age: '7d' },
  }

  constructor(
    private readonly alerts: TransactionAlerts,
    private readonly reporter: ErrorReporter
  ) {
    super()
  }

  async execute() {
    await this.alerts.analyzeJournal(this.payload.journalId)
  }

  async failed(error: Error) {
    // Le passage horaire rattrapera la transaction.
    await this.reporter.report('analyzeJournal', error, { journalId: this.payload.journalId })
  }
}
