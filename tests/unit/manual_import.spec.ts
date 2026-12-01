import { test } from '@japa/runner'
import { Secret } from '@adonisjs/core/helpers'
import { checkQuota, type QuotaEntry } from '#features/manual_import'
import { ImporterClient, ImporterError, errorMessage } from '#services/importer_client'
import { createTranslator } from '#lib/i18n'

/** Messages en français (langue par défaut), comme en production sans réglage. */
const fr = () => createTranslator('fr')

const MIN = 60_000
const limits = { maxPerDay: 2, minIntervalMinutes: 60, staleAfterMinutes: 30 }
const NOW = Date.parse('2026-11-30T15:00:00Z')
const DAY = '2026-11-30'

function entry(
  minutesAgo: number,
  status: QuotaEntry['status'] = 'success',
  day = DAY
): QuotaEntry {
  return { status, startedAtMs: NOW - minutesAgo * MIN, day }
}

test.group('Import forcé / quota', () => {
  test('premier import du jour autorisé', ({ assert }) => {
    assert.deepEqual(checkQuota([], NOW, DAY, limits, fr()), { ok: true, usedToday: 0 })
  })

  test('refusé si un import tourne déjà', ({ assert }) => {
    const decision = checkQuota([entry(5, 'running')], NOW, DAY, limits, fr())
    assert.isFalse(decision.ok)
  })

  test('un import bloqué depuis plus de 30 min ne bloque plus, mais compte', ({ assert }) => {
    const decision = checkQuota([entry(90, 'running')], NOW, DAY, limits, fr())
    assert.deepEqual(decision, { ok: true, usedToday: 1 })
  })

  test('refusé moins d’une heure après le précédent, avec le délai restant', ({ assert }) => {
    const decision = checkQuota([entry(20, 'failed')], NOW, DAY, limits, fr())
    assert.isFalse(decision.ok)
    if (!decision.ok) assert.include(decision.reason, '40 min')
  })

  test('plafond de 2 par jour, échecs compris', ({ assert }) => {
    const decision = checkQuota([entry(300, 'failed'), entry(120)], NOW, DAY, limits, fr())
    assert.isFalse(decision.ok)
    if (!decision.ok) assert.include(decision.reason, '2 imports forcés par jour')
  })

  test('les imports de la veille ne comptent pas dans le plafond', ({ assert }) => {
    const decision = checkQuota(
      [entry(900, 'success', '2026-11-29'), entry(800, 'success', '2026-11-29')],
      NOW,
      DAY,
      limits,
      fr()
    )
    assert.deepEqual(decision, { ok: true, usedToday: 0 })
  })
})

test.group('Import forcé / client du data importer', (group) => {
  const original = globalThis.fetch
  group.each.teardown(() => {
    globalThis.fetch = original
  })

  const client = new ImporterClient({
    url: 'http://importer.test/',
    secret: new Secret('0123456789abcdef'),
    directory: '/import',
  })

  test('envoie le secret dans le corps, jamais dans l’URL', async ({ assert }) => {
    let seenUrl = ''
    let seenBody = ''
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seenUrl = String(url)
      seenBody = String(init.body)
      return new Response(JSON.stringify({ message: 'Seems to have worked!' }), { status: 200 })
    }) as typeof fetch
    await client.autoImport()
    assert.equal(seenUrl, 'http://importer.test/autoimport')
    assert.include(seenBody, 'secret=0123456789abcdef')
    assert.include(seenBody, 'directory=%2Fimport')
  })

  test('« No files found » renvoyé en 200 est une erreur', async ({ assert }) => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'No files found.' }), { status: 200 })) as typeof fetch
    await assert.rejects(() => client.autoImport(), ImporterError)
  })

  test('une erreur 500 remonte le message de Laravel', async ({ assert }) => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: 'Please set CAN_POST_AUTOIMPORT=true' }), {
        status: 500,
      })) as typeof fetch
    await assert.rejects(() => client.autoImport(), /CAN_POST_AUTOIMPORT/)
  })

  test('message lisible depuis une page HTML d’erreur', ({ assert }) => {
    assert.equal(
      errorMessage(null, '<html><body><h1>Server   Error</h1></body></html>'),
      'Server Error'
    )
  })
})
