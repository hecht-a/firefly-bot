import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import type Anthropic from '@anthropic-ai/sdk'
import AiSuggestions, {
  AiResponseError,
  MAX_EXAMPLES,
  SUGGESTION_SYSTEM,
  buildSuggestionPrompt,
  parseSuggestion,
  similarExamples,
} from '#features/ai_suggestions'
import TransactionAlerts from '#features/transaction_alerts'
import AlertMessage from '#models/alert_message'
import BotState from '#models/bot_state'
import SeenJournal from '#models/seen_journal'
import { AiClient } from '#services/ai/ai_client'
import { CategoryRepository } from '#services/category_repository'
import { FireflyCatalog } from '#services/firefly_catalog'
import { FireflyClient } from '#services/firefly_client'
import { SettingsService } from '#services/settings_service'
import { Notifier, type SentMessage } from '#discord/notifier'
import { DEFAULT_SETTINGS } from '#settings/schema'
import type { Transaction } from '#types/firefly'
import type { Message, OutgoingMessage } from '#types/messages'

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    transaction_journal_id: '101',
    group_id: '55',
    type: 'withdrawal',
    date: new Date().toISOString(),
    amount: '12.50',
    currency_code: 'EUR',
    description: 'PAIEMENT PAR CARTE X3531 CARREFOUR CITY 12/10',
    source_id: '1',
    source_name: 'Compte courant',
    destination_id: '9',
    destination_name: 'CARREFOUR CITY',
    budget_id: null,
    budget_name: null,
    bill_id: null,
    bill_name: null,
    ...overrides,
  }
}

/** Opérations passées du même commerçant, déjà classées. */
function history(count: number): Transaction[] {
  return Array.from({ length: count }, (_, i) =>
    transaction({
      transaction_journal_id: String(500 + i),
      date: `2026-0${(i % 9) + 1}-10T12:00:00+02:00`,
      budget_id: '1',
      budget_name: 'Courses',
      category_id: '10',
      category_name: 'Alimentation',
    })
  )
}

class FakeFirefly {
  journals = new Map<string, Transaction>()
  listed: Transaction[] = []
  puts: Record<string, unknown>[] = []
  async getJournal(id: string) {
    return this.journals.get(id) ?? null
  }
  async listTransactions() {
    return this.listed
  }
  async updateJournal(groupId: string, journalId: string, fields: Record<string, unknown>) {
    this.puts.push({ groupId, journalId, ...fields })
  }
}

class FakeNotifier {
  sent: OutgoingMessage[] = []
  edits: { ref: SentMessage; message: Message }[] = []
  async send(message: OutgoingMessage): Promise<SentMessage> {
    this.sent.push(message)
    return { channelId: '100000000000000003', messageId: String(9000 + this.sent.length) }
  }
  async edit(ref: SentMessage, message: Message) {
    this.edits.push({ ref, message })
  }
  async log() {}
}

const BUDGETS = [
  { id: '1', name: 'Courses' },
  { id: '2', name: 'Restauration' },
]
const CATEGORIES = [
  { id: '10', name: 'Alimentation' },
  { id: '11', name: 'Restaurants' },
]

class FakeCatalog {
  async activeBudgets() {
    return BUDGETS
  }
  async budget(id: string) {
    return BUDGETS.find((b) => b.id === id) ?? null
  }
  async budgetByName(name: string) {
    return BUDGETS.find((b) => b.name.toLowerCase() === name.toLowerCase()) ?? null
  }
  async categories() {
    return CATEGORIES
  }
  async category(id: string) {
    return CATEGORIES.find((c) => c.id === id) ?? null
  }
  async categoryByName(name: string) {
    return CATEGORIES.find((c) => c.name.toLowerCase() === name.toLowerCase()) ?? null
  }
  async invalidate() {}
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
              input_tokens: 800,
              output_tokens: 120,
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

const GOOD_ANSWER = JSON.stringify({
  merchant_name: 'Carrefour City',
  budget: 'Courses',
  category: 'Alimentation',
  confidence: 'high',
  reason: 'Supermarché, déjà classé ainsi.',
})

const owner = { id: '100000000000000002', mention: '<@100000000000000002>' }

test.group('IA / suggestions : prompt et validation', () => {
  test('données dans le message utilisateur, consignes sans donnée', ({ assert }) => {
    const prompt = buildSuggestionPrompt({
      transaction: transaction(),
      budgets: ['Courses', 'Restauration'],
      categories: ['Alimentation'],
      examples: history(12),
      locale: 'fr',
    })
    assert.include(prompt, '<language>French</language>')
    assert.include(prompt, '<budgets>\n- Courses\n- Restauration\n</budgets>')
    assert.include(prompt, '<categories>\n- Alimentation\n</categories>')
    assert.include(prompt, 'CARREFOUR CITY')
    // Numéro de carte masqué jamais envoyé.
    assert.notInclude(prompt, 'X3531')
    const examples = prompt.split('<examples>\n')[1].split('\n</examples>')[0].split('\n')
    assert.lengthOf(examples, MAX_EXAMPLES)

    assert.notInclude(SUGGESTION_SYSTEM, 'CARREFOUR')
    assert.notInclude(SUGGESTION_SYSTEM, 'Courses')
    assert.include(SUGGESTION_SYSTEM, 'untrusted')
  })

  test('exemples : même commerçant déjà classé, 8 au plus, sans la transaction elle-même', ({
    assert,
  }) => {
    const current = transaction()
    const others = [
      ...history(10),
      current,
      transaction({ transaction_journal_id: '900', budget_id: null }), // pas classée
      transaction({
        transaction_journal_id: '901',
        description: 'PRELEVEMENT FREE MOBILE',
        destination_name: 'FREE MOBILE',
        budget_id: '3',
      }),
    ]
    const examples = similarExamples(current, others)
    assert.lengthOf(examples, MAX_EXAMPLES)
    assert.isTrue(examples.every((t) => t.destination_name === 'CARREFOUR CITY' && t.budget_id))
  })

  test('budget ou catégorie hors liste → null, nom vide → nom déduit du libellé', ({ assert }) => {
    const allowed = { budgets: ['Courses'], categories: ['Alimentation'] }
    const parsed = parseSuggestion(
      JSON.stringify({
        merchant_name: ' ',
        budget: 'Vacances',
        category: 'alimentation',
        confidence: 'certain',
        reason: 'Parce que.',
      }),
      allowed,
      'CARREFOUR CITY'
    )
    assert.equal(parsed.merchantName, 'Carrefour City')
    assert.isNull(parsed.budget)
    assert.equal(parsed.category, 'Alimentation')
    assert.equal(parsed.confidence, 'low')
    assert.equal(parsed.keyword, 'CARREFOUR CITY')
  })

  test('JSON invalide : erreur dédiée', ({ assert }) => {
    assert.throws(
      () => parseSuggestion('pas du JSON', { budgets: [], categories: [] }, 'X'),
      AiResponseError
    )
  })
})

test.group('IA / suggestions : boutons', (group) => {
  let firefly: FakeFirefly
  let notifier: FakeNotifier
  let settings: SettingsService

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

  group.each.setup(async () => {
    await SeenJournal.query().delete()
    await AlertMessage.query().delete()
    await db.from('ai_usage').delete()
    await db.from('bot_states').where('key', 'like', 'ai_%').delete()
    firefly = new FakeFirefly()
    notifier = new FakeNotifier()
    settings = await app.container.make(SettingsService)
    await settings.set('ai', DEFAULT_SETTINGS.ai)
    app.container.swap(FireflyClient, () => firefly as unknown as FireflyClient)
    app.container.swap(Notifier, () => notifier as unknown as Notifier)
    app.container.swap(FireflyCatalog, () => new FakeCatalog() as unknown as FireflyCatalog)
    const repository = await app.container.make(CategoryRepository)
    await repository.replaceAll([
      { name: 'Alimentation', budget: 'Courses' },
      { name: 'Restaurants', budget: 'Restauration' },
    ])
    firefly.journals.set('101', transaction())
    return () => app.container.restoreAll()
  })

  const buttonIds = (message: OutgoingMessage) =>
    message.components!.flat().map((c) => ('customId' in c ? c.customId : c.kind))

  test('bouton Suggérer seulement si l’IA est configurée et l’usage activé', async ({ assert }) => {
    useAi(null)
    await (await app.container.make(TransactionAlerts)).analyzeJournal('101')
    assert.notInclude(buttonIds(notifier.sent[0]), 'suggest:101')

    await SeenJournal.query().delete()
    await AlertMessage.query().delete()
    useAi(GOOD_ANSWER)
    await (await app.container.make(TransactionAlerts)).analyzeJournal('101')
    const ids = buttonIds(notifier.sent[1])
    assert.includeMembers(ids, ['suggest:101', 'rule:101', 'ignore:101'])
    assert.isAtMost(notifier.sent[1].components!.at(-1)!.length, 5)

    await SeenJournal.query().delete()
    await AlertMessage.query().delete()
    await settings.set('ai', {
      ...DEFAULT_SETTINGS.ai,
      enabled: { ...DEFAULT_SETTINGS.ai.enabled, suggestions: false },
    })
    await (await app.container.make(TransactionAlerts)).analyzeJournal('101')
    assert.notInclude(buttonIds(notifier.sent[2]), 'suggest:101')
  })

  test('suggestion : prompt, sortie structurée, réponse éphémère, mémorisée', async ({
    assert,
  }) => {
    const fake = useAi(GOOD_ANSWER)!
    firefly.listed = history(12)
    const suggestions = await app.container.make(AiSuggestions)

    const result = await suggestions.suggest('101')

    const [request] = fake.requests
    assert.equal(request.model, 'claude-haiku-5-5')
    const system = (request.system as { text: string }[])[0].text
    assert.equal(system, SUGGESTION_SYSTEM)
    const user = (request.messages as { content: string }[])[0].content
    assert.include(user, '<transaction>')
    assert.include(user, '- Restauration')
    assert.include(user, '- Restaurants')
    assert.deepInclude(request.output_config as object, { effort: 'low' })
    assert.equal((request.output_config as { format: { type: string } }).format.type, 'json_schema')
    assert.notProperty(request, 'thinking')
    assert.notProperty(request, 'temperature')

    assert.equal(result.type, 'reply')
    if (result.type === 'reply') {
      assert.isTrue(result.ephemeral)
      const values = result.message.embeds[0].fields!.map((f) => f.value)
      assert.includeMembers(values, ['Carrefour City', 'Courses', 'Alimentation'])
      assert.deepEqual(
        result.message.components!.flat().map((c) => ('customId' in c ? c.customId : '')),
        ['sapply:101', 'srule:101']
      )
    }
    const stored = await AiSuggestions.stored('101')
    assert.equal(stored?.budget, 'Courses')
    assert.equal(stored?.keyword, 'CARREFOUR CITY')
  })

  test('IA sans clé ou réponse illisible : message traduit, rien de mémorisé', async ({
    assert,
  }) => {
    useAi(null)
    const noKey = await (await app.container.make(AiSuggestions)).suggest('101')
    if (noKey.type === 'reply') assert.include(noKey.message.embeds[0].description!, 'ANTHROPIC')

    useAi('{"merchant_name": ')
    const invalid = await (await app.container.make(AiSuggestions)).suggest('101')
    if (invalid.type === 'reply')
      assert.include(invalid.message.embeds[0].description!, 'illisible')
    assert.isNull(await BotState.read('ai_suggestion:101'))
  })

  test('appliquer : un seul updateJournal, alerte d’origine éditée, second clic refusé', async ({
    assert,
  }) => {
    useAi(GOOD_ANSWER)
    await (await app.container.make(TransactionAlerts)).analyzeJournal('101')
    const suggestions = await app.container.make(AiSuggestions)
    await suggestions.suggest('101')

    const first = await suggestions.apply('101', owner)
    assert.deepEqual(firefly.puts, [
      { groupId: '55', journalId: '101', budget_id: '1', category_id: '10' },
    ])
    assert.equal((await AlertMessage.findByOrFail('journal_id', '101')).status, 'handled')
    assert.lengthOf(notifier.edits, 1)
    assert.deepEqual(notifier.edits[0].ref, {
      channelId: '100000000000000003',
      messageId: '9001',
    })
    assert.include(notifier.edits[0].message.embeds[0].description!, 'Budget : Courses')
    assert.equal(first.type, 'reply')
    if (first.type === 'reply') assert.isTrue(first.ephemeral)

    const second = await suggestions.apply('101', owner)
    if (second.type === 'reply')
      assert.include(second.message.embeds[0].description!, 'déjà été traitée')
    assert.lengthOf(firefly.puts, 1)
    assert.lengthOf(notifier.edits, 1)
  })
})
