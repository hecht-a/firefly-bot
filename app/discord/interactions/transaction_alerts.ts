import app from '@adonisjs/core/services/app'
import Check from '#features/check'
import TransactionAlerts from '#features/transaction_alerts'
import type { ComponentHandler, SlashCommand } from '#discord/types'
import { Colors } from '#types/messages'
import { translator } from '#lib/i18n'

export const commands: SlashCommand[] = [
  {
    name: 'check',
    ephemeral: true,
    async handle() {
      const check = await app.container.make(Check)
      const summary = await check.run()
      const tr = await translator()
      const lines = [
        tr.t('check.transactions', { count: summary.transactions }),
        tr.t('check.budgets', { count: summary.budgets }),
        tr.t('check.bills', { count: summary.bills }),
      ]
      if (summary.failures.length) {
        lines.push(tr.t('check.failures', { steps: summary.failures.join(', ') }))
      }
      return {
        type: 'reply',
        message: {
          embeds: [
            {
              title: tr.t('check.title'),
              description: lines.join('\n'),
              color: summary.failures.length ? Colors.warning : Colors.success,
            },
          ],
        },
      }
    },
  },
]

export const handlers: ComponentHandler[] = [
  {
    prefix: 'budget',
    kind: 'select',
    defer: 'update',
    async handle(ctx) {
      const [journalId] = ctx.args
      const [budgetId] = ctx.values
      const alerts = await app.container.make(TransactionAlerts)
      return alerts.assignBudget(journalId, budgetId, ctx.user)
    },
  },
  {
    // Listes de catégories (1/2 et 2/2) : `cat:<journalId>:<partie>`
    prefix: 'cat',
    kind: 'select',
    defer: 'update',
    async handle(ctx) {
      const [journalId] = ctx.args
      const [categoryId] = ctx.values
      const alerts = await app.container.make(TransactionAlerts)
      return alerts.assignCategory(journalId, categoryId, ctx.user)
    },
  },
  {
    prefix: 'ignore',
    kind: 'button',
    defer: 'update',
    async handle(ctx) {
      const [journalId] = ctx.args
      const alerts = await app.container.make(TransactionAlerts)
      return alerts.ignore(journalId, ctx.user)
    },
  },
]
