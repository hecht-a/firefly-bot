import app from '@adonisjs/core/services/app'
import { Job, exponentialBackoff } from '@adonisjs/queue'
import type { JobOptions } from '@adonisjs/queue/types'
import { ErrorReporter } from '#services/error_reporter'
import { runTask, type TaskName } from '#services/tasks'

interface Payload {
  task: TaskName
}

/**
 * Tâche planifiée (voir `start/scheduler.ts`). Exécutée par le worker.
 */
export default class ScheduledTaskJob extends Job<Payload> {
  static options: JobOptions = {
    name: 'ScheduledTask',
    // Firefly coupé au moment du rapport ou du tri : on réessaie pendant ~2 h
    // (1, 2, 4, 8, 16, 30, 30… min) plutôt que de perdre la tâche.
    maxRetries: 8,
    retry: { backoff: exponentialBackoff({ baseDelay: '1m', maxDelay: '30m', multiplier: 2 }) },
    timeout: '10m',
    removeOnComplete: true,
    removeOnFail: { age: '7d' },
  }

  async execute() {
    await runTask(this.payload.task)
  }

  async failed(error: Error) {
    const reporter = await app.container.make(ErrorReporter)
    await reporter.report('scheduledTask', error, { task: this.payload.task })
  }
}
