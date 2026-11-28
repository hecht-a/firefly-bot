import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import BudgetAlerts, { budgetLevel } from '#features/budget_alerts'
import BudgetAlert from '#models/budget_alert'
import { BudgetStatusService, type BudgetStatus } from '#services/budget_status'
import { FireflyClient } from '#services/firefly_client'
import { Notifier } from '#discord/notifier'
import type { OutgoingMessage } from '#types/messages'

const BUDGET_IDS = ['test-b1', 'test-b2', 'test-b3']

function status(id: string, spent: number, limit: number): BudgetStatus {
  return { id, name: `Budget ${id}`, spent, limit, ratio: limit > 0 ? spent / limit : 0 }
}

/**
 * Remplace les dépendances externes par des fakes et renvoie les messages postés.
 */
function setup(statuses: () => BudgetStatus[]) {
  const sent: OutgoingMessage[] = []
  app.container.swap(
    BudgetStatusService,
    () => ({ compute: async () => statuses() }) as unknown as BudgetStatusService
  )
  app.container.swap(
    FireflyClient,
    () =>
      ({
        listBudgetTransactions: async () => [
          { date: '2026-11-02', description: 'Petit', amount: '-5.00' },
          { date: '2026-11-03', description: 'Gros', amount: '-90.00' },
          { date: '2026-11-04', description: 'Moyen', amount: '-40.00' },
          { date: '2026-11-05', description: 'Minuscule', amount: '-1.00' },
        ],
      }) as unknown as FireflyClient
  )
  app.container.swap(
    Notifier,
    () =>
      ({
        send: async (message: OutgoingMessage) => {
          sent.push(message)
          return { channelId: '1', messageId: String(sent.length) }
        },
      }) as unknown as Notifier
  )
  return sent
}

test.group('alertes de budget (F2)', (group) => {
  group.each.setup(async () => {
    await BudgetAlert.query().whereIn('budget_id', BUDGET_IDS).delete()
    return () => {
      app.container.restoreAll([BudgetStatusService, FireflyClient, Notifier])
    }
  })

  test('niveaux de seuil', ({ assert }) => {
    assert.equal(budgetLevel(status('x', 79, 100)), 0)
    assert.equal(budgetLevel(status('x', 80, 100)), 80)
    assert.equal(budgetLevel(status('x', 100, 100)), 100)
    assert.equal(budgetLevel(status('x', 500, 0)), 0)
  })

  test('une seule alerte par seuil et par mois', async ({ assert }) => {
    let spent = 85
    const sent = setup(() => [status('test-b1', spent, 100)])
    const alerts = await app.container.make(BudgetAlerts)

    assert.equal(await alerts.run(), 1)
    assert.equal(await alerts.run(), 0)

    spent = 120
    assert.equal(await alerts.run(), 1)
    assert.equal(await alerts.run(), 0)

    assert.lengthOf(sent, 2)
    assert.equal(sent[0].channel, 'finances')
    assert.include(sent[0].embeds[0].title!, '🟠')
    assert.include(sent[1].embeds[0].title!, '🔴')
  })

  test('saut direct à 100 % : pas d’alerte à 80 % ensuite', async ({ assert }) => {
    let spent = 150
    const sent = setup(() => [status('test-b2', spent, 100)])
    const alerts = await app.container.make(BudgetAlerts)

    assert.equal(await alerts.run(), 1)
    spent = 85
    assert.equal(await alerts.run(), 0)
    assert.lengthOf(sent, 1)
  })

  test('budget sans limite ou sous 80 % : aucune alerte', async ({ assert }) => {
    const sent = setup(() => [status('test-b3', 500, 0), status('test-b1', 10, 100)])
    const alerts = await app.container.make(BudgetAlerts)
    assert.equal(await alerts.run(), 0)
    assert.lengthOf(sent, 0)
  })

  test('les 3 plus grosses dépenses figurent dans l’embed', async ({ assert }) => {
    const sent = setup(() => [status('test-b1', 95, 100)])
    const alerts = await app.container.make(BudgetAlerts)
    await alerts.run()
    const top = sent[0].embeds[0].fields!.find((f) => f.name.startsWith('Plus grosses'))!
    const lines = top.value.split('\n')
    assert.lengthOf(lines, 3)
    assert.include(lines[0], 'Gros')
    assert.include(lines[1], 'Moyen')
    assert.include(lines[2], 'Petit')
  })
})
