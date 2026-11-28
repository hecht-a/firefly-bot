import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import env from '#start/env'
import { signatureHeader } from '#lib/signature'
import { TransactionQueue } from '#services/transaction_queue'

class FakeQueue {
  enqueued: string[] = []
  async enqueue(journalId: string) {
    this.enqueued.push(journalId)
  }
}

const secret = () => env.get('FIREFLY_WEBHOOK_SECRET')!.release()

const payload = {
  uuid: '6b1c8f2e-0000-4000-8000-000000000000',
  user_id: 1,
  user_group_id: 1,
  trigger: 'STORE_TRANSACTION',
  response: 'TRANSACTIONS',
  url: 'http://firefly-bot:3333/webhooks/firefly',
  version: 'v1',
  content: {
    id: 55,
    group_title: null,
    transactions: [
      { transaction_journal_id: '101', type: 'withdrawal', description: 'Un libellé à l’accent/é' },
      { transaction_journal_id: '102', type: 'deposit', description: 'Salaire' },
    ],
  },
}

// Firefly signe le corps exact produit par json_encode (slashs et non-ASCII échappés).
const rawBody = JSON.stringify(payload)
  .replace(/\//g, '\\/')
  .replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)

test.group('Webhook Firefly', (group) => {
  let queue: FakeQueue

  group.each.setup(() => {
    queue = new FakeQueue()
    app.container.swap(TransactionQueue, () => queue as unknown as TransactionQueue)
    return () => app.container.restoreAll()
  })

  test('refuse un webhook sans signature', async ({ client }) => {
    const response = await client
      .post('/webhooks/firefly')
      .header('content-type', 'application/json')
      .unsafeJson(rawBody)
    response.assertStatus(401)
  })

  test('refuse une signature invalide', async ({ client, assert }) => {
    const response = await client
      .post('/webhooks/firefly')
      .header('content-type', 'application/json')
      .header('signature', signatureHeader('mauvais-secret', rawBody))
      .unsafeJson(rawBody)
    response.assertStatus(401)
    assert.lengthOf(queue.enqueued, 0)
  })

  test('met en file les retraits d’un webhook signé', async ({ client, assert }) => {
    const response = await client
      .post('/webhooks/firefly')
      .header('content-type', 'application/json')
      .header('signature', signatureHeader(secret(), rawBody))
      .unsafeJson(rawBody)
    response.assertStatus(202)
    response.assertBodyContains({ queued: 1 })
    assert.deepEqual(queue.enqueued, ['101'])
  })

  test('ignore les autres déclencheurs', async ({ client, assert }) => {
    const body = JSON.stringify({ ...payload, trigger: 'UPDATE_TRANSACTION' })
    const response = await client
      .post('/webhooks/firefly')
      .header('content-type', 'application/json')
      .header('signature', signatureHeader(secret(), body))
      .unsafeJson(body)
    response.assertStatus(202)
    assert.lengthOf(queue.enqueued, 0)
  })
})
