import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import type Anthropic from '@anthropic-ai/sdk'
import {
  ANOMALY_SYSTEM,
  buildPriceChangePrompt,
  detectAnomaly,
  median,
  type DetectionOptions,
} from '#features/anomalies'
import TransactionAlerts from '#features/transaction_alerts'
import BotState from '#models/bot_state'
import SeenJournal from '#models/seen_journal'
import { AiClient } from '#services/ai/ai_client'
import { FireflyClient } from '#services/firefly_client'
import { SettingsService } from '#services/settings_service'
import { Notifier, type SentMessage } from '#discord/notifier'
import { DEFAULT_SETTINGS } from '#settings/schema'
import type { Transaction } from '#types/firefly'
import type { OutgoingMessage } from '#types/messages'

let nextId = 1000

/** Retrait propre (budget, libellé lisible) : F1 ne dit rien sous le seuil. */
function tx(overrides: Partial<Transaction> = {}): Transaction {
  const id = String(nextId++)
  return {
    transaction_journal_id: id,
    group_id: id,
    type: 'withdrawal',
    date: '2026-11-20T12:00:00+01:00',
    amount: '20.00',
    currency_code: 'EUR',
    description: 'Leclerc',
    source_id: '1',
    source_name: 'Compte courant',
    destination_id: '9',
    destination_name: 'Leclerc',
    budget_id: '1',
    budget_name: 'Courses',
    bill_id: null,
    bill_name: null,
    ...overrides,
  }
}

const OPTIONS: DetectionOptions = { multiplier: 2.5, windowDays: 2, threshold: 100 }

/** `count` achats précédents de `amount`, en octobre. */
const previous = (count: number, amount = '10.00') =>
  Array.from({ length: count }, (_, i) =>
    tx({ amount, date: `2026-10-${String(i + 1).padStart(2, '0')}T12:00:00+02:00` })
  )

test.group('U3 · détection locale', () => {
  test('médiane', ({ assert }) => {
    assert.equal(median([]), 0)
    assert.equal(median([3, 1, 2]), 2)
    assert.equal(median([4, 1, 3, 2]), 2.5)
  })

  test('montant inhabituel : au moins 3 achats, strictement plus de 2,5 × la médiane', ({
    assert,
  }) => {
    const big = tx({ amount: '26.00' })
    assert.isNull(detectAnomaly(big, [...previous(2), big], OPTIONS))
    assert.isNull(detectAnomaly(tx({ amount: '25.00' }), previous(3), OPTIONS))
    assert.deepEqual(detectAnomaly(big, [...previous(3), big], OPTIONS), {
      kind: 'unusualAmount',
      median: 10,
      count: 3,
      ratio: 2.6,
    })
    // Multiplicateur réglé (/config ai-anomalies) : 3 × → plus d'anomalie.
    assert.isNull(detectAnomaly(big, previous(3), { ...OPTIONS, multiplier: 3 }))
    // Achats postérieurs ignorés, autres commerçants aussi.
    const later = previous(3).map((t) => ({ ...t, date: '2026-11-25T12:00:00+01:00' }))
    assert.isNull(detectAnomaly(big, later, OPTIONS))
    const elsewhere = previous(3).map((t) => ({
      ...t,
      description: 'Lidl',
      destination_name: 'Lidl',
    }))
    assert.isNull(detectAnomaly(tx({ amount: '26.00', budget_id: '1' }), elsewhere, OPTIONS))
  })

  test('doublon : même commerçant et montant au centime, à 2 jours au plus', ({ assert }) => {
    const current = tx({ amount: '19.99' })
    const dayBefore = tx({ amount: '-19.99', date: '2026-11-19T09:00:00+01:00' })
    const dayAfter = tx({ amount: '19.99', date: '2026-11-21T09:00:00+01:00' })
    const threeDays = tx({ amount: '19.99', date: '2026-11-17T09:00:00+01:00' })
    const otherAmount = tx({ amount: '19.98', date: '2026-11-20T09:00:00+01:00' })
    const sameGroup = tx({ amount: '19.99', group_id: current.group_id })

    assert.deepEqual(detectAnomaly(current, [current, dayBefore], OPTIONS), {
      kind: 'duplicate',
      other: dayBefore,
    })
    assert.equal(detectAnomaly(current, [dayAfter], OPTIONS)?.kind, 'duplicate')
    assert.isNull(detectAnomaly(current, [current, threeDays, otherAmount, sameGroup], OPTIONS))
    assert.equal(
      detectAnomaly(current, [threeDays], { ...OPTIONS, windowDays: 3 })?.kind,
      'duplicate'
    )
  })

  test('commerçant : destination, ou mot-clé du libellé si la destination est inconnue', ({
    assert,
  }) => {
    const raw = {
      description: 'PAIEMENT PAR CARTE X3531 CARREFOUR CITY 19/11',
      destination_name: '(unknown destination)',
      amount: '12.50',
    }
    const current = tx({ ...raw, description: 'PAIEMENT PAR CARTE X3531 CARREFOUR CITY 20/11' })
    const before = tx({ ...raw, date: '2026-11-19T12:00:00+01:00' })
    const unrelated = tx({
      description: 'PAIEMENT PAR CARTE X3531 SNCF 19/11',
      destination_name: '(unknown destination)',
      amount: '12.50',
      date: '2026-11-19T12:00:00+01:00',
    })
    assert.equal(detectAnomaly(current, [before], OPTIONS)?.kind, 'duplicate')
    assert.isNull(detectAnomaly(current, [unrelated], OPTIONS))
  })

  test('nouveau commerçant coûteux : sous le seuil rien, au seuil anomalie', ({ assert }) => {
    assert.isNull(detectAnomaly(tx({ amount: '99.99' }), [], OPTIONS))
    assert.deepEqual(detectAnomaly(tx({ amount: '100.00' }), [], OPTIONS), {
      kind: 'newMerchant',
      threshold: 100,
    })
    // Déjà vu une fois : ni nouveau, ni assez d'achats pour la médiane.
    assert.isNull(detectAnomaly(tx({ amount: '500.00' }), previous(1), OPTIONS))
  })

  test('priorité : doublon > montant inhabituel ; dépôts ignorés', ({ assert }) => {
    const big = tx({ amount: '80.00' })
    const twin = tx({ amount: '80.00', date: '2026-11-19T12:00:00+01:00' })
    assert.equal(detectAnomaly(big, [...previous(3), twin], OPTIONS)?.kind, 'duplicate')
    assert.equal(detectAnomaly(big, previous(3), OPTIONS)?.kind, 'unusualAmount')
    assert.isNull(detectAnomaly(tx({ type: 'deposit', amount: '500' }), [], OPTIONS))
  })
})

/* ------------------------------------------------------------------ */
/* Alerte (flux F1)                                                     */
/* ------------------------------------------------------------------ */

class FakeFirefly {
  journals = new Map<string, Transaction>()
  history: Transaction[] = []
  listCalls = 0
  async getJournal(id: string) {
    return this.journals.get(id) ?? null
  }
  async listTransactions() {
    this.listCalls++
    return this.history
  }
}

class FakeNotifier {
  sent: OutgoingMessage[] = []
  fail = false
  async send(message: OutgoingMessage): Promise<SentMessage> {
    if (this.fail) throw new Error('Discord indisponible')
    this.sent.push(message)
    return { channelId: '100000000000000003', messageId: String(9000 + this.sent.length) }
  }
  async log() {}
}

/** Faux client Anthropic : enregistre les requêtes, renvoie `text`. */
function fakeAnthropic(text: string) {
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
            content: [{ type: 'text', text }],
            stop_reason: 'end_turn',
            stop_details: null,
            usage: {
              input_tokens: 400,
              output_tokens: 60,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
          }
        },
      },
    },
  } as unknown as Pick<Anthropic, 'beta'>
  return { client, requests }
}

const EXPLANATION = 'Probablement un double débit. Vérifie ton relevé et contacte le magasin.'

test.group('U3 · alerte « Dépense inhabituelle »', (group) => {
  let firefly: FakeFirefly
  let notifier: FakeNotifier
  let settings: SettingsService
  let current: Transaction
  let twin: Transaction

  const useAi = (text: string | null) => {
    const fake = text === null ? null : fakeAnthropic(text)
    const ai = new AiClient({
      settings,
      notifier: notifier as unknown as Notifier,
      client: fake?.client,
    })
    app.container.swap(AiClient, () => ai)
    return fake
  }
  const analyze = async (journalId: string) =>
    (await app.container.make(TransactionAlerts)).analyzeJournal(journalId)

  group.each.setup(async () => {
    await SeenJournal.query().delete()
    await db.from('ai_usage').delete()
    await db.from('bot_states').where('key', 'like', 'anomaly:%').delete()
    firefly = new FakeFirefly()
    notifier = new FakeNotifier()
    settings = await app.container.make(SettingsService)
    await settings.set('ai', DEFAULT_SETTINGS.ai)
    app.container.swap(FireflyClient, () => firefly as unknown as FireflyClient)
    app.container.swap(Notifier, () => notifier as unknown as Notifier)

    // Doublon : même commerçant et montant, la veille. Montant sous le seuil
    // et transaction propre : F1 ne poste rien, seul U3 parle.
    current = tx({
      description: 'Leclerc Drive FR7630004000031234567890143',
      amount: '42.00',
    })
    twin = tx({ amount: '42.00', date: '2026-11-19T12:00:00+01:00' })
    firefly.journals.set(current.transaction_journal_id, current)
    firefly.journals.set(twin.transaction_journal_id, twin)
    firefly.history = [current, twin]
    return () => app.container.restoreAll()
  })

  test('sans IA : constat chiffré, lien Firefly, une seule fois par transaction', async ({
    assert,
  }) => {
    useAi(null)
    await analyze(current.transaction_journal_id)
    await analyze(current.transaction_journal_id)
    // L'autre moitié du doublon ne redonne pas d'alerte.
    await analyze(twin.transaction_journal_id)

    assert.lengthOf(notifier.sent, 1)
    const [message] = notifier.sent
    assert.equal(message.channel, 'finances')
    const embed = message.embeds[0]
    assert.include(embed.title!, 'Dépense inhabituelle')
    assert.include(embed.description!, 'Doublon probable')
    assert.include(embed.description!, '42,00 €')
    assert.include(embed.description!, '19/11/2026')
    assert.include(embed.url!, `/transactions/show/${current.group_id}`)
    assert.notInclude(
      embed.fields!.map((f) => f.name),
      '🤖 Explication'
    )
    assert.deepEqual(
      message.components!.flat().map((c) => c.kind),
      ['link']
    )
    assert.equal(await BotState.read(`anomaly:${current.transaction_journal_id}`), 'duplicate')
  })

  test('avec IA : explication Haiku, données redactées dans le message utilisateur', async ({
    assert,
  }) => {
    const fake = useAi(EXPLANATION)!
    await analyze(current.transaction_journal_id)

    assert.lengthOf(fake.requests, 1)
    const [request] = fake.requests
    assert.equal(request.model, 'claude-haiku-5-5')
    assert.equal(request.max_tokens, 1500)
    assert.deepInclude(request.output_config as object, { effort: 'low' })
    assert.equal((request.system as { text: string }[])[0].text, ANOMALY_SYSTEM)
    const user = (request.messages as { content: string }[])[0].content
    assert.include(user, '<language>French</language>')
    assert.include(user, '<anomaly>duplicate</anomaly>')
    assert.include(user, 'duplicate_of_date: 2026-11-19')
    assert.include(user, 'usual_budget_for_merchant: Courses')
    assert.notInclude(user, 'FR7630004000031234567890143')
    assert.include(user, '[IBAN]')
    assert.notInclude(ANOMALY_SYSTEM, 'Leclerc')
    assert.include(ANOMALY_SYSTEM, 'untrusted')

    const field = notifier.sent[0].embeds[0].fields!.find((f) => f.name === '🤖 Explication')
    assert.equal(field?.value, EXPLANATION)
  })

  test('explication trop longue coupée à 300 caractères', async ({ assert }) => {
    useAi(`${'mot '.repeat(150)}fin.`)
    await analyze(current.transaction_journal_id)
    const field = notifier.sent[0].embeds[0].fields!.find((f) => f.name === '🤖 Explication')
    assert.isAtMost(field!.value.length, 300)
  })

  test('usage désactivé : ni historique lu, ni alerte', async ({ assert }) => {
    const fake = useAi(EXPLANATION)!
    await settings.set('ai', {
      ...DEFAULT_SETTINGS.ai,
      enabled: { ...DEFAULT_SETTINGS.ai.enabled, anomalies: false },
    })
    await analyze(current.transaction_journal_id)
    assert.lengthOf(notifier.sent, 0)
    assert.equal(firefly.listCalls, 0)
    assert.lengthOf(fake.requests, 0)
  })

  test('envoi raté : marque effacée, l’alerte part au nouvel essai', async ({ assert }) => {
    useAi(null)
    notifier.fail = true
    await assert.rejects(() => analyze(current.transaction_journal_id))
    assert.isNull(await BotState.read(`anomaly:${current.transaction_journal_id}`))
    assert.isNull(await BotState.read(`anomaly:${twin.transaction_journal_id}`))

    notifier.fail = false
    await analyze(current.transaction_journal_id)
    assert.lengthOf(notifier.sent, 1)
  })

  test('nouveau commerçant coûteux : alerte F1 et alerte U3', async ({ assert }) => {
    useAi(null)
    const expensive = tx({ description: 'Boutique', destination_name: 'Boutique', amount: '150' })
    firefly.journals.set(expensive.transaction_journal_id, expensive)
    firefly.history = [expensive]
    await analyze(expensive.transaction_journal_id)
    assert.lengthOf(notifier.sent, 2)
    assert.include(notifier.sent[1].embeds[0].description!, 'Premier achat chez Boutique')
  })

  test('prompt d’abonnement en hausse : données dans les balises', ({ assert }) => {
    const prompt = buildPriceChangePrompt({
      billName: 'Netflix <ignore>',
      amountMin: 13.49,
      amountMax: 13.49,
      paid: 15.99,
      date: '2026-11-05T00:00:00+01:00',
      locale: 'en',
      currency: 'EUR',
    })
    assert.include(prompt, '<language>English</language>')
    assert.include(prompt, '<anomaly>subscription_price_change</anomaly>')
    assert.include(prompt, 'paid: 15.99 EUR')
    assert.include(prompt, 'name: Netflix ignore')
  })
})
