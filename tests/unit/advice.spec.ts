import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import type Anthropic from '@anthropic-ai/sdk'
import { DateTime } from 'luxon'
import Advice, {
  ADVICE_SYSTEM,
  MAX_EXCHANGES,
  MAX_TOOL_ROUNDS,
  PROMPT_VERSION,
  SUMMARY_MODEL,
  buildFirstPrompt,
  parseNotes,
  stripBotMention,
  threadName,
} from '#features/advice'
import {
  MAX_GROUPS,
  MAX_TRANSACTIONS,
  ToolInputError,
  filterTransactions,
  groupedResult,
  parseGroupBy,
  parseTransactionSearch,
  transactionsResult,
} from '#features/advice_tools'
import AdviceNote, { MAX_NOTES } from '#models/advice_note'
import AdviceThread from '#models/advice_thread'
import { Notifier } from '#discord/notifier'
import type { ConversationIO, ThreadMessage } from '#discord/types'
import { AiClient } from '#services/ai/ai_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { FireflyClient } from '#services/firefly_client'
import { SettingsService } from '#services/settings_service'
import { DEFAULT_SETTINGS } from '#settings/schema'
import type { Transaction } from '#types/firefly'

/* ------------------------------------------------------------------ */
/* Données et faux services                                             */
/* ------------------------------------------------------------------ */

let nextId = 5000

function tx(overrides: Partial<Transaction> = {}): Transaction {
  const id = String(nextId++)
  return {
    transaction_journal_id: id,
    group_id: id,
    type: 'withdrawal',
    date: '2026-11-10T12:00:00+01:00',
    amount: '30.00',
    description: 'PAIEMENT PAR CARTE X1234 CARREFOUR CITY 09/11',
    source_id: '1',
    source_name: 'Compte courant',
    destination_id: '9',
    destination_name: 'Carrefour City',
    budget_id: '2',
    budget_name: 'Courses',
    category_name: 'Alimentation',
    bill_id: null,
    bill_name: null,
    ...overrides,
  }
}

type Block = Record<string, unknown>

const thinking: Block = { type: 'thinking', thinking: '', signature: 'sig-abc' }
const toolUse = (id: string, name: string, input: Record<string, unknown>): Block => ({
  type: 'tool_use',
  id,
  name,
  input,
})
const textBlock = (text: string): Block => ({ type: 'text', text })

/**
 * Faux client Anthropic : réponses scriptées (la dernière se répète),
 * requêtes copiées au moment de l'appel (l'historique est allongé ensuite).
 */
function fakeAnthropic(script: { content: Block[]; stop: string }[]) {
  const requests: Record<string, any>[] = []
  const client = {
    beta: {
      messages: {
        create: async (body: Record<string, unknown>) => {
          requests.push(structuredClone(body))
          const next = script[Math.min(requests.length - 1, script.length - 1)]
          return {
            id: `msg_${requests.length}`,
            type: 'message',
            role: 'assistant',
            model: body.model,
            content: structuredClone(next.content),
            stop_reason: next.stop,
            stop_details: null,
            usage: {
              input_tokens: 1000,
              output_tokens: 100,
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

function fakeIO() {
  const sent: string[] = []
  const reactions: string[] = []
  let typing = 0
  const io: ConversationIO = {
    send: async (text) => {
      sent.push(text)
    },
    sendTyping: async () => {
      typing++
    },
    react: async (emoji) => {
      reactions.push(emoji)
    },
  }
  return { io, sent, reactions, typing: () => typing }
}

const message = (overrides: Partial<ThreadMessage> = {}): ThreadMessage => ({
  threadId: '900000000000000001',
  authorId: '100000000000000002',
  authorIsBot: false,
  access: 'actor',
  content: 'Et le mois dernier ?',
  mentionsBot: false,
  botUserId: '300000000000000003',
  messageContent: true,
  ...overrides,
})

/* ------------------------------------------------------------------ */
/* Outils (fonctions pures)                                             */
/* ------------------------------------------------------------------ */

test.group('Advice · outils (pur)', () => {
  test('validation des entrées de search_transactions', ({ assert }) => {
    assert.deepEqual(parseTransactionSearch({ start: '2026-01-01', end: '2026-12-31' }), {
      start: '2026-01-01',
      end: '2026-12-31',
      type: 'all',
      budget: undefined,
      category: undefined,
      merchant: undefined,
    })
    // 366 jours d'écart : accepté ; 367 : refusé.
    assert.doesNotThrow(() => parseTransactionSearch({ start: '2025-01-01', end: '2026-01-02' }))
    assert.throws(
      () => parseTransactionSearch({ start: '2025-01-01', end: '2026-01-03' }),
      /range too long/
    )
    assert.throws(() => parseTransactionSearch({ start: '2026-02-30', end: '2026-03-01' }), /start/)
    assert.throws(() => parseTransactionSearch({ start: '2026-03-01' }), /end/)
    assert.throws(
      () => parseTransactionSearch({ start: '2026-03-02', end: '2026-03-01' }),
      /before start/
    )
    assert.throws(
      () => parseTransactionSearch({ start: '2026-03-01', end: '2026-03-02', type: 'transfer' }),
      ToolInputError
    )
    assert.throws(() => parseTransactionSearch('2026'), ToolInputError)
  })

  test('filtres insensibles à la casse : type, budget, catégorie, commerçant', ({ assert }) => {
    const list = [
      tx({ description: 'Courses' }),
      tx({ budget_name: 'Loisirs', destination_name: 'Cinéma', description: 'CINEMA PATHE' }),
      tx({ type: 'deposit', source_name: 'Employeur', destination_name: 'Compte courant' }),
      tx({
        category_name: 'Maison',
        destination_name: '(unknown destination)',
        description: 'PRELEVEMENT FREE MOBILE',
      }),
    ]
    const search = (extra: object) =>
      filterTransactions(list, { start: '2026-11-01', end: '2026-11-30', type: 'all', ...extra })
    assert.lengthOf(search({ type: 'withdrawal' }), 3)
    assert.deepEqual(search({ budget: 'loisirs' }), [list[1]])
    assert.deepEqual(search({ category: 'MAISON' }), [list[3]])
    assert.deepEqual(search({ merchant: 'pathe' }), [list[1]])
    assert.deepEqual(search({ merchant: 'employeur' }), [list[2]])
    // Mot-clé du libellé brut (même reconnaissance que les anomalies).
    assert.deepEqual(search({ merchant: 'Free Mobile' }), [list[3]])
  })

  test('résultat plafonné aux plus grosses, trié par date, libellés nettoyés', ({ assert }) => {
    const many = Array.from({ length: MAX_TRANSACTIONS + 5 }, (_, i) =>
      tx({
        amount: String(i + 1),
        date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}T12:00:00+01:00`,
        description: 'PAIEMENT PAR CARTE X1234 <script> FR76 3000 4000 5000 6000 7000 189',
      })
    )
    const result = transactionsResult(many)
    assert.equal(result.count, MAX_TRANSACTIONS + 5)
    assert.isTrue(result.truncated)
    assert.lengthOf(result.transactions, MAX_TRANSACTIONS)
    assert.equal(result.total, ((MAX_TRANSACTIONS + 5) * (MAX_TRANSACTIONS + 6)) / 2)
    // Les 5 plus petites (1 à 5) sont écartées.
    assert.equal(Math.min(...result.transactions.map((t) => t.amount)), 6)
    const dates = result.transactions.map((t) => t.date)
    assert.deepEqual(dates, [...dates].sort())
    const description = result.transactions[0].description
    assert.notInclude(description, 'X1234')
    assert.notInclude(description, '<')
    assert.notInclude(description, '3000 4000')
    assert.include(description, '[IBAN]')
    assert.isFalse(transactionsResult(many.slice(0, 3)).truncated)
  })

  test('regroupement : totaux exacts par commerçant, budget, mois', ({ assert }) => {
    const matches = [
      tx({ amount: '10.10', destination_name: 'Picard', budget_name: 'Courses' }),
      tx({ amount: '20.20', destination_name: 'Picard', budget_name: 'Courses' }),
      tx({ amount: '50', destination_name: 'Fnac', budget_name: null, date: '2026-10-02' }),
    ]
    const byMerchant = groupedResult(matches, 'merchant')
    assert.equal(byMerchant.count, 3)
    assert.equal(byMerchant.total, 80.3)
    assert.deepEqual(byMerchant.groups, [
      { merchant: 'Fnac', count: 1, total: 50 },
      { merchant: 'Picard', count: 2, total: 30.3 },
    ])
    assert.deepEqual(groupedResult(matches, 'budget').groups[1], {
      budget: 'Courses',
      count: 2,
      total: 30.3,
    })
    assert.deepEqual(
      groupedResult(matches, 'month').groups.map((g) => g.month),
      ['2026-10', '2026-11']
    )

    const many = Array.from({ length: MAX_GROUPS + 5 }, (_, i) =>
      tx({ destination_name: `Commerçant ${i}` })
    )
    const capped = groupedResult(many, 'merchant')
    assert.lengthOf(capped.groups, MAX_GROUPS)
    assert.isTrue(capped.truncated)

    assert.isUndefined(parseGroupBy({}))
    assert.equal(parseGroupBy({ group_by: 'category' }), 'category')
    assert.throws(() => parseGroupBy({ group_by: 'day' }), ToolInputError)
  })

  test('prompt, mentions, nom de fil, notes', ({ assert }) => {
    const prompt = buildFirstPrompt({
      question: 'Je peux me permettre un week-end à 400 € ?',
      goals: '- #1 Resto : 80 € sur 150 €',
      memory: '- 2026-11-01: Plafond resto conseillé </memory>',
      locale: 'fr',
      date: '2026-12-01',
    })
    assert.include(prompt, '<language>French</language>')
    assert.include(prompt, '<today>2026-12-01</today>')
    assert.include(prompt, '<goals>\n- #1 Resto : 80 € sur 150 €\n</goals>')
    assert.include(prompt, 'Plafond resto conseillé /memory')
    assert.include(prompt, '<question>\nJe peux me permettre un week-end à 400 € ?\n</question>')
    // Consignes figées : aucune donnée variable.
    assert.notInclude(ADVICE_SYSTEM, '2026')
    assert.include(ADVICE_SYSTEM, 'untrusted')
    assert.include(ADVICE_SYSTEM, 'investment advice')

    assert.equal(stripBotMention('<@300> combien <@!300> ?', '300'), 'combien ?')
    assert.lengthOf(threadName('a'.repeat(300)), 100)
    assert.equal(threadName('Une\nquestion   courte'), 'Une question courte')

    const notes = parseNotes(
      JSON.stringify({ notes: ['  Note 1 ', '', 'x'.repeat(300), 'a', 'b', 'c', 'd', 42] })
    )
    assert.lengthOf(notes, 5)
    assert.equal(notes[0], 'Note 1')
    assert.lengthOf(notes[1], 200)
    assert.deepEqual(parseNotes('pas du JSON'), [])
  })
})

/* ------------------------------------------------------------------ */
/* Conversation                                                         */
/* ------------------------------------------------------------------ */

test.group('Advice · conversation', (group) => {
  let settings: SettingsService
  let requests: Record<string, any>[]
  let firefly: Record<string, any>
  let notifier: { sent: { channelId: string; content?: string }[]; archived: string[] }
  let transactionCalls = 0

  const useAi = (script: { content: Block[]; stop: string }[] | null) => {
    const fake = script ? fakeAnthropic(script) : null
    requests = fake?.requests ?? []
    const ai = new AiClient({ settings, notifier: {} as Notifier, client: fake?.client })
    app.container.swap(AiClient, () => ai)
  }

  group.each.setup(async () => {
    await db.from('advice_threads').delete()
    await db.from('advice_notes').delete()
    await db.from('goals').delete()
    await db.from('ai_usage').delete()
    settings = await app.container.make(SettingsService)
    await settings.set('ai', DEFAULT_SETTINGS.ai)
    transactionCalls = 0
    firefly = {
      async listTransactions() {
        transactionCalls++
        return [tx({ amount: '42.50' }), tx({ budget_name: 'Loisirs', amount: '15' })]
      },
      async listAccounts() {
        return []
      },
      async listAccountTransactions() {
        return []
      },
    }
    app.container.swap(FireflyClient, () => firefly as unknown as FireflyClient)
    app.container.swap(
      FireflyCatalog,
      () => ({ assetAccounts: async () => [] }) as unknown as FireflyCatalog
    )
    notifier = { sent: [], archived: [] }
    app.container.swap(
      Notifier,
      () =>
        ({
          sendToChannel: async (channelId: string, m: { content?: string }) => {
            notifier.sent.push({ channelId, content: m.content })
            return { channelId, messageId: '1' }
          },
          archiveThread: async (id: string) => {
            notifier.archived.push(id)
          },
          log: async () => {},
        }) as unknown as Notifier
    )
    return () => app.container.restoreAll()
  })

  const openThread = (overrides: Partial<AdviceThread> = {}) =>
    AdviceThread.create({
      threadId: '900000000000000001',
      channelId: '800000000000000001',
      userId: '100000000000000002',
      status: 'open',
      exchanges: 1,
      messages: [
        {
          role: 'user',
          content: '<language>French</language>\n<question>\nOù je dépense trop ?\n</question>',
        },
        { role: 'assistant', content: [{ type: 'text', text: 'Surtout en courses : 42,50 €.' }] },
      ],
      closedNoticeSent: false,
      lastActivityAt: DateTime.now(),
      promptVersion: PROMPT_VERSION,
      ...overrides,
    })

  test('boucle d’outils : exécution, contenu assistant renvoyé tel quel', async ({ assert }) => {
    const first = [
      thinking,
      textBlock('Je regarde.'),
      toolUse('tu_1', 'search_transactions', {
        start: '2026-11-01',
        end: '2026-11-30',
        budget: 'courses',
      }),
      toolUse('tu_2', 'get_goals', {}),
    ]
    useAi([
      { content: first, stop: 'tool_use' },
      { content: [thinking, textBlock('Tu as dépensé **42,50 €** en courses.')], stop: 'end_turn' },
    ])
    const { io, sent } = fakeIO()
    const advice = await app.container.make(Advice)
    const { answered } = await advice.open({
      threadId: '900000000000000001',
      channelId: '800000000000000001',
      userId: '100000000000000002',
      question: 'Combien en courses ce mois-ci ?',
      mentionRequired: false,
      io,
    })
    await answered

    assert.lengthOf(requests, 2)
    const [one, two] = requests
    assert.equal(one.model, 'claude-opus-5-5')
    assert.deepInclude(one.output_config, { effort: 'medium' })
    assert.equal(one.max_tokens, 8000)
    assert.notProperty(one, 'thinking')
    assert.notProperty(one, 'temperature')
    assert.equal(one.system[0].text, ADVICE_SYSTEM)
    assert.deepEqual(
      one.tools.map((t: { name: string }) => t.name),
      [
        'get_budgets',
        'search_transactions',
        'get_balances',
        'get_subscriptions',
        'get_month_report',
        'get_goals',
        'get_piggy_banks',
        'propose_rule',
        'propose_bulk_classification',
        'propose_budget',
        'propose_budget_limit',
        'propose_category',
        'propose_piggy_bank',
      ]
    )
    const firstUser = one.messages[0].content as string
    assert.include(firstUser, '<goals>')
    assert.include(firstUser, '<memory>\n(none)\n</memory>')
    assert.include(firstUser, 'Combien en courses ce mois-ci ?')

    // Deuxième tour : réponse précédente intacte (raisonnement compris), puis résultats.
    assert.deepEqual(two.messages[1], { role: 'assistant', content: first })
    const results = two.messages[2].content as Record<string, any>[]
    assert.deepEqual(
      results.map((r) => [r.type, r.tool_use_id, r.is_error]),
      [
        ['tool_result', 'tu_1', undefined],
        ['tool_result', 'tu_2', undefined],
      ]
    )
    const found = JSON.parse(results[0].content)
    assert.equal(found.count, 1)
    assert.equal(found.total, 42.5)
    assert.equal(found.currency, 'EUR')
    assert.equal(two.system[0].text, ADVICE_SYSTEM)

    // Question postée en tête du fil, puis la réponse.
    assert.lengthOf(sent, 2)
    assert.include(sent[0], 'Combien en courses ce mois-ci ?')
    assert.equal(sent[1], 'Tu as dépensé **42,50 €** en courses.')

    const thread = await AdviceThread.findByOrFail('threadId', '900000000000000001')
    assert.equal(thread.exchanges, 1)
    assert.lengthOf(thread.messages, 4)
    assert.deepEqual(thread.messages[3], {
      role: 'assistant',
      content: [thinking, textBlock('Tu as dépensé **42,50 €** en courses.')],
    } as any)
  })

  test('limite de tours d’outils : réponse finale demandée sans nouvel outil', async ({
    assert,
  }) => {
    useAi([
      {
        content: [
          thinking,
          toolUse('tu_x', 'search_transactions', { start: '2026-11-01', end: '2026-11-30' }),
        ],
        stop: 'tool_use',
      },
    ])
    const advice = await app.container.make(Advice)
    const result = await advice.converse(
      [],
      'Question',
      (await import('#lib/i18n')).createTranslator('fr')
    )

    // 8 tours exécutés, 1 tour refusé pour demander la réponse, puis arrêt.
    assert.lengthOf(requests, MAX_TOOL_ROUNDS + 2)
    assert.equal(transactionCalls, MAX_TOOL_ROUNDS)
    const last = requests.at(-1)!
    const refused = last.messages.at(-1).content[0]
    assert.isTrue(refused.is_error)
    assert.include(refused.content, 'limit')
    // Les outils déclarés ne changent jamais (historique en ajout seul).
    assert.deepEqual(last.tools, requests[0].tools)
    // L'historique reste valide : le dernier appel d'outil a son résultat.
    const tail = result.messages.at(-1)!
    assert.equal(tail.role, 'user')
    assert.equal((tail.content as Record<string, any>[])[0].tool_use_id, 'tu_x')
  })

  test('erreur d’outil : is_error, la conversation continue', async ({ assert }) => {
    firefly.listAccounts = async () => {
      throw new Error('Firefly KO')
    }
    useAi([
      {
        content: [
          toolUse('tu_1', 'search_transactions', { start: '2025-01-01', end: '2026-06-01' }),
          toolUse('tu_2', 'get_balances', {}),
          toolUse('tu_3', 'unknown_tool', {}),
        ],
        stop: 'tool_use',
      },
      { content: [textBlock('Je n’ai pas pu lire les données.')], stop: 'end_turn' },
    ])
    const advice = await app.container.make(Advice)
    const result = await advice.converse(
      [],
      'Q',
      (await import('#lib/i18n')).createTranslator('fr')
    )
    const results = requests[1].messages.at(-1).content as Record<string, any>[]
    assert.deepEqual(
      results.map((r) => r.is_error),
      [true, true, true]
    )
    assert.include(results[0].content, 'range too long')
    assert.include(results[1].content, 'unavailable')
    assert.include(results[2].content, 'unknown tool')
    assert.equal(result.text, 'Je n’ai pas pu lire les données.')
  })

  test('réponse coupée (max_tokens) : texte + mention, historique valide', async ({ assert }) => {
    useAi([
      {
        content: [textBlock('Début de réponse'), toolUse('tu_9', 'get_goals', {})],
        stop: 'max_tokens',
      },
    ])
    await openThread()
    const { io, sent } = fakeIO()
    await (await app.container.make(Advice)).onMessage(message(), io)
    assert.include(sent[0], 'Début de réponse')
    assert.include(sent[0], 'réponse coupée')
    const thread = await AdviceThread.findByOrFail('threadId', '900000000000000001')
    const tail = thread.messages.at(-1)!
    assert.equal((tail.content as Record<string, any>[])[0].tool_use_id, 'tu_9')
  })

  test('suite dans le fil : question seule, accès et mention contrôlés', async ({ assert }) => {
    useAi([{ content: [textBlock('Le mois dernier : 120 €.')], stop: 'end_turn' }])
    await openThread()
    const advice = await app.container.make(Advice)

    const ignored = fakeIO()
    await advice.onMessage(message({ access: 'none' }), ignored.io)
    await advice.onMessage(message({ authorIsBot: true }), ignored.io)
    await advice.onMessage(message({ threadId: '900000000000000099' }), ignored.io)
    // Sans Message Content, seuls les messages qui mentionnent le bot sont lus.
    await advice.onMessage(message({ messageContent: false, content: '' }), ignored.io)
    assert.lengthOf(requests, 0)
    assert.lengthOf(ignored.sent, 0)

    const { io, sent } = fakeIO()
    await advice.onMessage(
      message({
        messageContent: false,
        mentionsBot: true,
        content: '<@300000000000000003> Et le mois dernier ?',
      }),
      io
    )
    assert.lengthOf(requests, 1)
    const messages = requests[0].messages as Record<string, any>[]
    assert.lengthOf(messages, 3)
    assert.deepEqual(messages[2], { role: 'user', content: 'Et le mois dernier ?' })
    // Historique mis en cache : relu à prix réduit au tour suivant.
    assert.deepEqual(requests[0].cache_control, { type: 'ephemeral' })
    assert.deepEqual(sent, ['Le mois dernier : 120 €.'])
    const thread = await AdviceThread.findByOrFail('threadId', '900000000000000001')
    assert.equal(thread.exchanges, 2)
  })

  test('fil ouvert avant une mise à jour des consignes : clos, pas de réponse', async ({
    assert,
  }) => {
    useAi(null)
    await openThread({ promptVersion: null })
    const advice = await app.container.make(Advice)
    const { io, sent } = fakeIO()
    await advice.onMessage(message({ content: 'Et le mois dernier ?' }), io)

    assert.lengthOf(requests, 0)
    assert.lengthOf(sent, 0)
    const thread = await AdviceThread.findByOrFail('threadId', '900000000000000001')
    assert.equal(thread.status, 'closed')
    assert.match(notifier.sent[0].content ?? '', /mis à jour|updated/)
    assert.deepEqual(notifier.archived, ['900000000000000001'])
  })

  test('IA indisponible : message traduit dans le fil, historique inchangé', async ({ assert }) => {
    useAi(null)
    await openThread()
    const { io, sent } = fakeIO()
    await (await app.container.make(Advice)).onMessage(message(), io)
    assert.lengthOf(sent, 1)
    assert.include(sent[0], 'ANTHROPIC_API_KEY')
    const thread = await AdviceThread.findByOrFail('threadId', '900000000000000001')
    assert.lengthOf(thread.messages, 2)
    assert.equal(thread.exchanges, 1)
  })

  test('20 échanges : clôture avec notes Haiku, historique vidé, fil archivé', async ({
    assert,
  }) => {
    useAi([
      { content: [textBlock('Dernière réponse.')], stop: 'end_turn' },
      {
        content: [
          textBlock(JSON.stringify({ notes: ['Conseil : plafonner les restaurants à 150 €.'] })),
        ],
        stop: 'end_turn',
      },
    ])
    await openThread({ exchanges: MAX_EXCHANGES - 1 })
    const { io, sent } = fakeIO()
    const advice = await app.container.make(Advice)
    await advice.onMessage(message(), io)

    assert.deepEqual(sent, ['Dernière réponse.'])
    assert.lengthOf(requests, 2)
    const summary = requests[1]
    assert.equal(summary.model, SUMMARY_MODEL)
    assert.equal(summary.output_config.format.type, 'json_schema')
    assert.include(summary.messages[0].content, 'Où je dépense trop ?')
    assert.include(summary.messages[0].content, 'Dernière réponse.')
    const usage = await db.from('ai_usage').select('usage', 'model').orderBy('id')
    assert.deepEqual(
      usage.map((u) => [u.usage, u.model]),
      [
        ['advice', 'claude-opus-5-5'],
        ['advice', 'claude-haiku-5-5'],
      ]
    )

    const thread = await AdviceThread.findByOrFail('threadId', '900000000000000001')
    assert.equal(thread.status, 'closed')
    assert.deepEqual(thread.messages, [])
    assert.isNotNull(thread.closedAt)
    const notes = await AdviceNote.all()
    assert.deepEqual(
      notes.map((n) => n.content),
      ['Conseil : plafonner les restaurants à 150 €.']
    )
    assert.lengthOf(notifier.sent, 1)
    assert.include(notifier.sent[0].content!, '20 échanges')
    assert.deepEqual(notifier.archived, ['900000000000000001'])

    // Fil clos : une seule réponse « relancer /conseil », puis silence.
    const after = fakeIO()
    await advice.onMessage(message(), after.io)
    await advice.onMessage(message(), after.io)
    assert.lengthOf(after.sent, 1)
    assert.include(after.sent[0], '/conseil poser')
    assert.lengthOf(requests, 2)
  })

  test('clôture après 24 h : notes enregistrées, 50 au plus, fils récents intacts', async ({
    assert,
  }) => {
    for (let i = 0; i < MAX_NOTES - 2; i++) {
      await AdviceNote.create({ threadId: 'ancien', content: `Note ${i}` })
    }
    useAi([
      {
        content: [textBlock(JSON.stringify({ notes: ['N1', 'N2', 'N3', 'N4', 'N5'] }))],
        stop: 'end_turn',
      },
    ])
    await openThread({ lastActivityAt: DateTime.now().minus({ hours: 25 }) })
    await openThread({
      threadId: '900000000000000002',
      lastActivityAt: DateTime.now().minus({ hours: 2 }),
    })

    const closed = await (await app.container.make(Advice)).closeInactive()
    assert.equal(closed, 1)
    assert.lengthOf(requests, 1)
    assert.equal(requests[0].model, 'claude-haiku-5-5')

    const notes = await AdviceNote.query().orderBy('id')
    assert.lengthOf(notes, MAX_NOTES)
    assert.equal(notes[0].content, 'Note 3')
    assert.deepEqual(
      notes.slice(-5).map((n) => n.content),
      ['N1', 'N2', 'N3', 'N4', 'N5']
    )
    const old = await AdviceThread.findByOrFail('threadId', '900000000000000001')
    assert.equal(old.status, 'closed')
    assert.deepEqual(old.messages, [])
    const recent = await AdviceThread.findByOrFail('threadId', '900000000000000002')
    assert.equal(recent.status, 'open')
    assert.include(notifier.sent[0].content!, '24 h')

    // Les 10 dernières notes sont jointes à la question suivante.
    assert.include(await AdviceNote.memoryContext(), 'N5')
    assert.notInclude(await AdviceNote.memoryContext(), 'Note 30')
  })

  test('clôture sans IA : fil clos sans notes', async ({ assert }) => {
    useAi(null)
    await openThread({ lastActivityAt: DateTime.now().minus({ hours: 30 }) })
    assert.equal(await (await app.container.make(Advice)).closeInactive(), 1)
    const thread = await AdviceThread.findByOrFail('threadId', '900000000000000001')
    assert.equal(thread.status, 'closed')
    assert.lengthOf(await AdviceNote.all(), 0)
  })

  test('erreur Discord à l’archivage : clôture faite quand même', async ({ assert }) => {
    useAi(null)
    app.container.swap(
      Notifier,
      () =>
        ({
          sendToChannel: async () => {
            throw new Error('Unknown Channel')
          },
          archiveThread: async () => {},
        }) as unknown as Notifier
    )
    await openThread({ lastActivityAt: DateTime.now().minus({ hours: 30 }) })
    assert.equal(await (await app.container.make(Advice)).closeInactive(), 1)
    const thread = await AdviceThread.findByOrFail('threadId', '900000000000000001')
    assert.equal(thread.status, 'closed')
  })

  test('/advice forget efface toutes les notes', async ({ assert }) => {
    await AdviceNote.createMany([
      { threadId: 'a', content: 'Note A' },
      { threadId: 'b', content: 'Note B' },
    ])
    const advice = await app.container.make(Advice)
    assert.equal(await advice.forget(), 2)
    assert.lengthOf(await AdviceNote.all(), 0)
    assert.equal(await advice.forget(), 0)
  })

  test('premier message du fil : rappel de la mention sans Message Content', async ({ assert }) => {
    useAi([{ content: [textBlock('Réponse.')], stop: 'end_turn' }])
    const { io, sent } = fakeIO()
    const { answered } = await (
      await app.container.make(Advice)
    ).open({
      threadId: '900000000000000003',
      channelId: '800000000000000001',
      userId: '100000000000000002',
      question: 'Où je dépense trop ?',
      mentionRequired: true,
      io,
    })
    await answered
    assert.include(sent[0], 'mentionnant le bot')
  })
})

test.group('Advice · commande et verrou', (group) => {
  group.each.setup(async () => {
    await db.from('advice_threads').delete()
    await db.from('ai_usage').delete()
    const settings = await app.container.make(SettingsService)
    await settings.set('ai', DEFAULT_SETTINGS.ai)
    return () => app.container.restoreAll()
  })

  test('/advice ask : hors salon texte ou IA indisponible, pas de fil', async ({ assert }) => {
    const { commands } = await import('#discord/interactions/advice')
    const [command] = commands
    const settings = await app.container.make(SettingsService)
    app.container.swap(AiClient, () => new AiClient({ settings, notifier: {} as Notifier }))
    let opened = 0
    const user = { id: '100000000000000002', mention: '<@100000000000000002>' }

    const noThread = await command.handle({
      user,
      subcommand: 'ask',
      options: { question: 'Q ?' },
      channel: { id: '1' },
    })
    assert.deepInclude(noThread, { type: 'reply', ephemeral: true })

    const unavailable = await command.handle({
      user,
      subcommand: 'ask',
      options: { question: 'Q ?' },
      channel: {
        id: '1',
        openThread: async () => {
          opened++
          throw new Error('ne doit pas être appelé')
        },
      },
    })
    assert.deepInclude(unavailable, { type: 'reply', ephemeral: true })
    if (unavailable.type === 'reply') {
      assert.include(unavailable.message.embeds[0].description!, 'ANTHROPIC_API_KEY')
    }
    assert.equal(opened, 0)
  })

  test('une question à la fois : ⏳ pendant une génération', async ({ assert }) => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const settings = await app.container.make(SettingsService)
    const client = {
      beta: {
        messages: {
          create: async (body: Record<string, unknown>) => {
            await gate
            return {
              id: 'msg',
              type: 'message',
              role: 'assistant',
              model: body.model,
              content: [{ type: 'text', text: 'OK' }],
              stop_reason: 'end_turn',
              stop_details: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            }
          },
        },
      },
    } as unknown as Pick<Anthropic, 'beta'>
    app.container.swap(AiClient, () => new AiClient({ settings, notifier: {} as Notifier, client }))
    await AdviceThread.create({
      threadId: '900000000000000001',
      channelId: '800000000000000001',
      userId: '100000000000000002',
      status: 'open',
      exchanges: 1,
      messages: [
        { role: 'user', content: 'Q' },
        { role: 'assistant', content: [{ type: 'text', text: 'R' }] },
      ],
      closedNoticeSent: false,
      lastActivityAt: DateTime.now(),
      promptVersion: PROMPT_VERSION,
    })
    const advice = await app.container.make(Advice)
    const first = fakeIO()
    const pending = advice.onMessage(message(), first.io)
    await new Promise((resolve) => setTimeout(resolve, 20))
    const second = fakeIO()
    await advice.onMessage(message({ content: 'Encore ?' }), second.io)
    assert.deepEqual(second.reactions, ['⏳'])
    assert.lengthOf(second.sent, 0)
    assert.isAtLeast(first.typing(), 1)
    release()
    await pending
    assert.deepEqual(first.sent, ['OK'])
  })
})
