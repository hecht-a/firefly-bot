import { test } from '@japa/runner'
import { Secret } from '@adonisjs/core/helpers'
import type { Logger } from '@adonisjs/core/logger'
import { FireflyClient, FireflyUnavailableError } from '#services/firefly_client'
import { findCause } from '#services/error_reporter'
import { missingPayDates } from '#features/bill_alerts'
import { serializeError } from '#lib/log_serializers'

const silentLogger = { warn() {}, error() {}, info() {}, debug() {} } as unknown as Logger

function client() {
  return new FireflyClient({
    baseUrl: 'http://firefly.test',
    token: new Secret('t'),
    logger: silentLogger,
    maxAttempts: 3,
    baseDelayMs: 1,
  })
}

/**
 * Remplace `fetch` le temps d'un test et compte les appels.
 */
function stubFetch(cleanup: (fn: () => void) => void, impl: () => Promise<Response>) {
  const original = globalThis.fetch
  const calls = { count: 0 }
  globalThis.fetch = (async () => {
    calls.count++
    return impl()
  }) as typeof fetch
  cleanup(() => {
    globalThis.fetch = original
  })
  return calls
}

function networkError(code: string) {
  return new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })
}

test.group('Résilience / retries Firefly', () => {
  test('un GET en 502 est réessayé puis signale la panne', async ({ assert, cleanup }) => {
    const calls = stubFetch(cleanup, async () => new Response('', { status: 502 }))
    await assert.rejects(() => client().request('GET', '/about'), /injoignable/)
    assert.equal(calls.count, 3)
  })

  test('un POST en timeout n’est pas rejoué (résultat incertain)', async ({ assert, cleanup }) => {
    const calls = stubFetch(cleanup, async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })
    await assert.rejects(() => client().request('POST', '/rules', { body: {} }), /incertain/)
    assert.equal(calls.count, 1)
  })

  test('un POST en 500 n’est pas rejoué', async ({ assert, cleanup }) => {
    const calls = stubFetch(cleanup, async () => new Response('', { status: 500 }))
    await assert.rejects(() => client().request('POST', '/transactions', { body: {} }))
    assert.equal(calls.count, 1)
  })

  test('un POST refusé avant envoi (ECONNREFUSED) est rejoué', async ({ assert, cleanup }) => {
    const calls = stubFetch(cleanup, async () => {
      throw networkError('ECONNREFUSED')
    })
    await assert.rejects(() => client().request('POST', '/rules', { body: {} }))
    assert.equal(calls.count, 3)
  })

  test('un POST idempotent (trigger de règle) est rejoué', async ({ assert, cleanup }) => {
    const calls = stubFetch(cleanup, async () => new Response('', { status: 504 }))
    await assert.rejects(() =>
      client().triggerRule('1', { start: '2026-11-01', end: '2026-11-02' })
    )
    assert.equal(calls.count, 3)
  })

  test('une seule émission « unavailable » par panne dans le process', async ({
    assert,
    cleanup,
  }) => {
    stubFetch(cleanup, async () => new Response('', { status: 503 }))
    const firefly = client()
    let emitted = 0
    firefly.on('unavailable', () => emitted++)
    await assert.rejects(() => firefly.request('GET', '/about'))
    await assert.rejects(() => firefly.request('GET', '/about'))
    assert.equal(emitted, 1)
  })
})

test.group('Résilience / erreurs enveloppées', () => {
  test('retrouve une panne Firefly dans la chaîne des causes (erreur de la queue)', ({
    assert,
  }) => {
    const root = new FireflyUnavailableError('/about', 'HTTP 503')
    const wrapped = new Error('E_JOB_MAX_ATTEMPTS_REACHED', { cause: root })
    assert.strictEqual(findCause(wrapped, FireflyUnavailableError), root)
    assert.isNull(findCause(new Error('autre'), FireflyUnavailableError))
  })

  test('le sérialiseur de logs ne garde ni corps de requête ni URL', ({ assert }) => {
    const error = Object.assign(new Error('Invalid Form Body'), {
      status: 400,
      method: 'PATCH',
      url: 'https://discord.com/api/v10/webhooks/1/SECRET_TOKEN/messages/@original',
      requestBody: { json: { embeds: [{ title: '💸 1 234,56 € - Carrefour' }] } },
    })
    const serialized = JSON.stringify(serializeError(error))
    assert.include(serialized, 'Invalid Form Body')
    assert.include(serialized, '"status":400')
    assert.notInclude(serialized, 'SECRET_TOKEN')
    assert.notInclude(serialized, 'Carrefour')
  })
})

test.group('Résilience / abonnement manquant en fin de mois', () => {
  test('une échéance du 30 est signalée le 2 du mois suivant', ({ assert }) => {
    assert.deepEqual(missingPayDates(['2026-10-30'], [], '2026-11-02', '2026-10-01'), [
      '2026-10-30',
    ])
  })

  test('pas d’alerte avant 3 jours de retard ni si un paiement proche existe', ({ assert }) => {
    assert.deepEqual(missingPayDates(['2026-10-30'], [], '2026-11-01', '2026-10-01'), [])
    assert.deepEqual(
      missingPayDates(['2026-10-30'], ['2026-11-01T00:00:00+01:00'], '2026-11-05', '2026-10-01'),
      []
    )
  })
})
