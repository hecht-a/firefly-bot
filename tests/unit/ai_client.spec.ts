import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import type Anthropic from '@anthropic-ai/sdk'
import { AiClient, AiRefusalError, AiUnavailableError } from '#services/ai/ai_client'
import { costMicroUsd } from '#services/ai/pricing'
import { SettingsService } from '#services/settings_service'
import { DEFAULT_SETTINGS } from '#settings/schema'
import type { Notifier } from '#discord/notifier'
import type { OutgoingMessage } from '#types/messages'

/**
 * Faux client Anthropic : enregistre les requêtes et renvoie une réponse
 * avec l'usage demandé (aucun appel réel, aucun coût).
 */
function fakeAnthropic(options: { stop?: string; usage?: Partial<Anthropic.Beta.BetaUsage> } = {}) {
  const requests: Record<string, unknown>[] = []
  const client = {
    beta: {
      messages: {
        create: async (body: Record<string, unknown>) => {
          requests.push(body)
          return {
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: body.model,
            content: [{ type: 'text', text: 'Conseil.' }],
            stop_reason: options.stop ?? 'end_turn',
            stop_details: options.stop === 'refusal' ? { category: 'cyber' } : null,
            usage: {
              input_tokens: 1000,
              output_tokens: 500,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
              ...options.usage,
            },
          }
        },
      },
    },
  } as unknown as Pick<Anthropic, 'beta'>
  return { client, requests }
}

const notifier = () => {
  const logs: Omit<OutgoingMessage, 'channel'>[] = []
  return {
    logs,
    notifier: {
      log: async (m: Omit<OutgoingMessage, 'channel'>) => logs.push(m),
    } as unknown as Notifier,
  }
}

test.group('IA / client', (group) => {
  let settings: SettingsService

  group.each.setup(async () => {
    await db.from('ai_usage').delete()
    await db.from('bot_states').where('key', 'like', 'ai_budget_%').delete()
    settings = await app.container.make(SettingsService)
    await settings.set('ai', DEFAULT_SETTINGS.ai)
  })

  test('sans clé, l’IA est indisponible', async ({ assert }) => {
    const ai = new AiClient({ settings, notifier: notifier().notifier })
    assert.isFalse(ai.isConfigured)
    await assert.rejects(() => ai.ensureAvailable('report'), AiUnavailableError)
  })

  test('usage désactivé refusé', async ({ assert }) => {
    await settings.set('ai', {
      ...DEFAULT_SETTINGS.ai,
      enabled: { ...DEFAULT_SETTINGS.ai.enabled, report: false },
    })
    const ai = new AiClient({
      settings,
      notifier: notifier().notifier,
      client: fakeAnthropic().client,
    })
    try {
      await ai.ensureAvailable('report')
      assert.fail('aurait dû refuser')
    } catch (error) {
      assert.instanceOf(error, AiUnavailableError)
      assert.equal((error as AiUnavailableError).reason, 'disabled')
    }
  })

  test('Opus : repli serveur demandé, consignes en cache ; Haiku : pas de repli', async ({
    assert,
  }) => {
    const fake = fakeAnthropic()
    const ai = new AiClient({ settings, notifier: notifier().notifier, client: fake.client })
    await ai.create({
      usage: 'report',
      system: 'Consignes',
      messages: [{ role: 'user', content: 'Q' }],
    })
    await ai.create({
      usage: 'suggestions',
      system: 'Consignes',
      messages: [{ role: 'user', content: 'Q' }],
    })

    const [opus, haiku] = fake.requests
    assert.equal(opus.model, 'claude-opus-5-5')
    assert.deepEqual(opus.betas, ['server-side-fallback-2026-07-01'])
    assert.equal(opus.fallbacks, 'default')
    assert.deepEqual((opus.system as { cache_control: unknown }[])[0].cache_control, {
      type: 'ephemeral',
    })
    assert.equal(haiku.model, 'claude-haiku-5-5')
    assert.notProperty(haiku, 'fallbacks')
    // Appel isolé : pas de cache de l'historique (écriture sans relecture).
    assert.notProperty(opus, 'cache_control')
  })

  test('conversation : cache automatique de l’historique demandé', async ({ assert }) => {
    const fake = fakeAnthropic()
    const ai = new AiClient({ settings, notifier: notifier().notifier, client: fake.client })
    await ai.create({
      usage: 'advice',
      system: 'S',
      messages: [{ role: 'user', content: 'Q' }],
      cacheConversation: true,
    })
    assert.deepEqual(fake.requests[0].cache_control, { type: 'ephemeral' })
  })

  test('détail du mois par usage : appels, coût, part lue en cache', async ({ assert }) => {
    const ai = new AiClient({
      settings,
      notifier: notifier().notifier,
      client: fakeAnthropic({ usage: { input_tokens: 1000, cache_read_input_tokens: 3000 } })
        .client,
    })
    const call = (usage: 'advice' | 'suggestions') =>
      ai.create({ usage, system: 'S', messages: [{ role: 'user', content: 'Q' }] })
    await call('advice')
    await call('advice')
    await call('suggestions')

    const breakdown = await ai.monthBreakdown()
    assert.deepEqual(
      breakdown.map((b) => [b.usage, b.calls]),
      [
        ['advice', 2],
        ['suggestions', 1],
      ]
    )
    assert.equal(breakdown[0].cacheReadShare, 0.75)
    assert.isAbove(breakdown[0].costMicroUsd, breakdown[1].costMicroUsd)
  })

  test('modèle imposé par la requête : remplace le réglage, usage inchangé', async ({ assert }) => {
    const fake = fakeAnthropic()
    const ai = new AiClient({ settings, notifier: notifier().notifier, client: fake.client })
    await ai.create({
      usage: 'advice',
      model: 'claude-haiku-5-5',
      system: 'S',
      messages: [{ role: 'user', content: 'Q' }],
    })
    assert.equal(fake.requests[0].model, 'claude-haiku-5-5')
    assert.notProperty(fake.requests[0], 'fallbacks')
    const [row] = await db.from('ai_usage').select('usage', 'model')
    assert.deepEqual({ ...row }, { usage: 'advice', model: 'claude-haiku-5-5' })

    // L'usage désactivé reste refusé, même avec un modèle imposé.
    await settings.set('ai', {
      ...DEFAULT_SETTINGS.ai,
      enabled: { ...DEFAULT_SETTINGS.ai.enabled, advice: false },
    })
    await assert.rejects(
      () =>
        ai.create({
          usage: 'advice',
          model: 'claude-haiku-5-5',
          system: 'S',
          messages: [{ role: 'user', content: 'Q' }],
        }),
      AiUnavailableError
    )
  })

  test('consommation enregistrée et coût estimé', async ({ assert }) => {
    const ai = new AiClient({
      settings,
      notifier: notifier().notifier,
      client: fakeAnthropic().client,
    })
    await ai.create({ usage: 'report', system: 'S', messages: [{ role: 'user', content: 'Q' }] })
    // Opus 5.5 : 1000 × 4 + 500 × 20 = 14 000 µ$
    assert.equal(await ai.monthSpendMicroUsd(), 14_000)
    assert.equal(
      costMicroUsd('claude-haiku-5-5', {
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
      350
    )
  })

  test('refus du modèle : erreur dédiée, consommation quand même comptée', async ({ assert }) => {
    const ai = new AiClient({
      settings,
      notifier: notifier().notifier,
      client: fakeAnthropic({ stop: 'refusal' }).client,
    })
    await assert.rejects(
      () => ai.create({ usage: 'report', system: 'S', messages: [{ role: 'user', content: 'Q' }] }),
      AiRefusalError
    )
    assert.isAbove(await ai.monthSpendMicroUsd(), 0)
  })

  test('plafond : avertissement à 80 % puis à 100 %, une seule fois, puis IA coupée', async ({
    assert,
  }) => {
    // Plafond 0,02 $ = 20 000 µ$ ; chaque appel Opus coûte 14 000 µ$.
    await settings.set('ai', { ...DEFAULT_SETTINGS.ai, monthlyBudgetUsd: 0.02 })
    const sink = notifier()
    const ai = new AiClient({ settings, notifier: sink.notifier, client: fakeAnthropic().client })
    const call = () =>
      ai.create({ usage: 'report', system: 'S', messages: [{ role: 'user', content: 'Q' }] })

    await call() // 14 000 : 70 %
    assert.lengthOf(sink.logs, 0)
    await call() // 28 000 : passe 80 % et 100 % dans le même appel
    assert.lengthOf(sink.logs, 2)
    await assert.rejects(call, AiUnavailableError)
    assert.lengthOf(sink.logs, 2)
  })
})
