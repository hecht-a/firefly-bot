import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import type Anthropic from '@anthropic-ai/sdk'
import { DateTime } from 'luxon'
import Advice, { ALL_ADVICE_TOOLS, PROMPT_VERSION } from '#features/advice'
import { PROPOSAL_TOOLS, proposalUpdatesBlock } from '#features/advice_proposal_tools'
import { selectTransactions } from '#features/proposals/bulk_proposal'
import { nextMonth } from '#features/proposals/budget_limit_proposal'
import { checkTargetDate } from '#features/proposals/piggy_bank_proposal'
import Proposals from '#features/proposals/proposals'
import { ProposalInvalidError } from '#features/proposals/types'
import AdviceThread from '#models/advice_thread'
import AiProposal from '#models/ai_proposal'
import { Notifier, type SentMessage } from '#discord/notifier'
import type { ConversationIO, ThreadMessage } from '#discord/types'
import { AiClient } from '#services/ai/ai_client'
import { CategoryRepository } from '#services/category_repository'
import { FireflyCatalog } from '#services/firefly_catalog'
import { FireflyClient } from '#services/firefly_client'
import { SettingsService } from '#services/settings_service'
import { createTranslator } from '#lib/i18n'
import { addDays, currentMonth, monthPeriod, today } from '#lib/period'
import { DEFAULT_SETTINGS } from '#settings/schema'
import type { JournalFields, Rule, Transaction } from '#types/firefly'
import type { Message } from '#types/messages'

/*
 * Actions IA, étapes 2 et 3 : types de proposition A1, A3 à A7 et outils de
 * proposition de `/advice`. Firefly, Discord et Anthropic sont simulés.
 */

const fr = createTranslator('fr')
const owner = { id: '100000000000000002', mention: '<@100000000000000002>' }
const THREAD = '900000000000000001'
const ctx = { userId: owner.id, channelId: THREAD, threadId: THREAD }

let nextId = 7000

function tx(overrides: Partial<Transaction> = {}): Transaction {
  const id = String(nextId++)
  return {
    transaction_journal_id: id,
    group_id: `g${id}`,
    type: 'withdrawal',
    date: `${addDays(today(), -10)}T12:00:00+01:00`,
    amount: '-12.50',
    description: 'PAIEMENT PAR CARTE X1234 PICARD 12/11',
    source_id: '7',
    source_name: 'Compte courant',
    destination_id: '9',
    destination_name: 'Picard',
    budget_id: null,
    budget_name: null,
    category_id: null,
    category_name: null,
    bill_id: null,
    bill_name: null,
    ...overrides,
  }
}

const budgets = [
  { id: '1', name: 'Courses' },
  { id: '2', name: 'Transport' },
]
const categories = [
  { id: '10', name: 'Alimentation' },
  { id: '11', name: 'Déplacements' },
]

class FakeCatalog {
  invalidated = 0
  async assetAccounts() {
    return [
      { id: '7', name: 'Compte courant' },
      { id: '8', name: 'Livret A' },
      { id: '9', name: 'LDDS' },
    ]
  }
  async activeBudgets() {
    return budgets
  }
  async budget(id: string) {
    return budgets.find((b) => b.id === id) ?? null
  }
  async budgetByName(name: string) {
    return budgets.find((b) => b.name.toLowerCase() === name.trim().toLowerCase()) ?? null
  }
  async categories() {
    return categories
  }
  async category(id: string) {
    return categories.find((c) => c.id === id) ?? null
  }
  async categoryByName(name: string) {
    return categories.find((c) => c.name.toLowerCase() === name.trim().toLowerCase()) ?? null
  }
  async ruleGroupId(title: string) {
    return `group:${title}`
  }
  async invalidate() {
    this.invalidated++
  }
}

type Call = [string, ...unknown[]]

class FakeFirefly {
  calls: Call[] = []
  transactions: Transaction[] = []
  journals = new Map<string, Transaction | null>()
  failJournals = new Set<string>()
  rules: Record<string, { id: string; attributes: Rule }[]> = {}
  budgetList = [
    { id: '1', attributes: { name: 'Courses', active: true } },
    { id: '2', attributes: { name: 'Transport', active: true } },
    { id: '3', attributes: { name: 'Vieux budget', active: false } },
  ]
  limits: { id: string; attributes: { start: string; end: string; amount: string } }[] = []
  piggyBanks: { id: string; attributes: Record<string, unknown> }[] = []

  async listTransactions(params: unknown) {
    this.calls.push(['listTransactions', params])
    return this.transactions
  }
  async listRulesInGroup(groupId: string) {
    return this.rules[groupId] ?? []
  }
  async createRule(rule: Rule) {
    this.calls.push(['createRule', rule])
    return { type: 'rules', id: `r${this.calls.length}`, attributes: rule }
  }
  async triggerRule(id: string, period: unknown) {
    this.calls.push(['triggerRule', id, period])
  }
  async getJournal(id: string) {
    if (this.journals.has(id)) return this.journals.get(id) ?? null
    return this.transactions.find((t) => t.transaction_journal_id === id) ?? null
  }
  async updateJournal(groupId: string, journalId: string, fields: JournalFields) {
    if (this.failJournals.has(journalId)) throw new Error('Firefly KO')
    this.calls.push(['updateJournal', groupId, journalId, fields])
  }
  async listBudgets() {
    return this.budgetList
  }
  async createBudget(input: unknown) {
    this.calls.push(['createBudget', input])
    return { type: 'budgets', id: '42', attributes: input }
  }
  async listBudgetLimits(budgetId: string, period: unknown) {
    this.calls.push(['listBudgetLimits', budgetId, period])
    return this.limits
  }
  async createBudgetLimit(budgetId: string, input: unknown) {
    this.calls.push(['createBudgetLimit', budgetId, input])
    return { type: 'budget_limits', id: '77', attributes: input }
  }
  async updateBudgetLimit(budgetId: string, limitId: string, input: unknown) {
    this.calls.push(['updateBudgetLimit', budgetId, limitId, input])
    return { type: 'budget_limits', id: limitId, attributes: input }
  }
  async listPiggyBanks() {
    return this.piggyBanks
  }
  async createPiggyBank(input: unknown) {
    this.calls.push(['createPiggyBank', input])
    return { type: 'piggy_banks', id: '55', attributes: input }
  }
  async createCategory(name: string) {
    this.calls.push(['createCategory', name])
  }
  async listAccounts() {
    return []
  }

  named(name: string) {
    return this.calls.filter((c) => c[0] === name)
  }
}

class FakeNotifier {
  posted: { channelId: string; message: Message }[] = []
  logs: unknown[] = []
  async sendToChannel(channelId: string, message: Message): Promise<SentMessage> {
    this.posted.push({ channelId, message })
    return { channelId, messageId: `9${this.posted.length}` }
  }
  async log(message: unknown) {
    this.logs.push(message)
  }
  async edit() {}
  async archiveThread() {}
}

let firefly: FakeFirefly
let catalog: FakeCatalog
let notifier: FakeNotifier
let settings: SettingsService

async function setup() {
  await AiProposal.query().delete()
  await db.from('advice_threads').delete()
  await db.from('ai_usage').delete()
  firefly = new FakeFirefly()
  catalog = new FakeCatalog()
  notifier = new FakeNotifier()
  settings = await app.container.make(SettingsService)
  await settings.set('ai', DEFAULT_SETTINGS.ai)
  await settings.set('savingsAccounts', ['Livret A', 'LDDS'])
  await settings.set('ruleGroups', DEFAULT_SETTINGS.ruleGroups)
  await settings.set('bankRawPrefixes', DEFAULT_SETTINGS.bankRawPrefixes)
  app.container.swap(FireflyClient, () => firefly as unknown as FireflyClient)
  app.container.swap(FireflyCatalog, () => catalog as unknown as FireflyCatalog)
  app.container.swap(Notifier, () => notifier as unknown as Notifier)
  const repository = await app.container.make(CategoryRepository)
  await repository.replaceAll([
    { name: 'Alimentation', budget: 'Courses' },
    { name: 'Animaux du bot' },
  ])
  return () => app.container.restoreAll()
}

const user = owner

async function create(kind: string, input: unknown) {
  return (await app.container.make(Proposals)).create(kind, input, ctx)
}

async function applied(kind: string, input: unknown) {
  const proposals = await app.container.make(Proposals)
  const { proposal } = await proposals.create(kind, input, ctx)
  await proposals.apply(proposal.id, user)
  return AiProposal.findOrFail(proposal.id)
}

async function expectInvalid(
  assert: { instanceOf: Function; equal: Function; fail: Function },
  promise: Promise<unknown>,
  key: string
): Promise<ProposalInvalidError> {
  try {
    await promise
  } catch (error) {
    assert.instanceOf(error, ProposalInvalidError)
    assert.equal((error as ProposalInvalidError).key, key)
    return error as ProposalInvalidError
  }
  assert.fail(`ProposalInvalidError ${key} attendue`)
  throw new Error('unreachable')
}

function fieldsOf(message: Message) {
  const fields = message.embeds[0].fields ?? []
  for (const field of fields) {
    if (field.value.length > 1024) throw new Error(`champ trop long : ${field.name}`)
  }
  return Object.fromEntries(fields.map((f) => [f.name, f.value]))
}

/* ------------------------------------------------------------------ */
/* A1 — règle                                                          */
/* ------------------------------------------------------------------ */

test.group('Propositions · A1 règle', (group) => {
  group.each.setup(setup)

  const rule = (o: Record<string, unknown> = {}) => ({
    merchant_name: 'Picard',
    keyword: 'picard',
    budget: 'courses',
    category: 'Alimentation',
    ...o,
  })

  test('validation : mot-clé, budget ou catégorie, noms inconnus, règle existante', async ({
    assert,
  }) => {
    await expectInvalid(
      assert,
      create('rule', rule({ keyword: ' pi ' })),
      'proposals.rule.invalid.keyword'
    )
    await expectInvalid(
      assert,
      create('rule', rule({ budget: undefined, category: ' ' })),
      'proposals.rule.invalid.nothing'
    )
    const unknown = await expectInvalid(
      assert,
      create('rule', rule({ budget: 'Vacances' })),
      'proposals.invalid.unknownBudget'
    )
    assert.equal(unknown.params.names, 'Courses, Transport')
    await expectInvalid(
      assert,
      create('rule', rule({ category: 'Inventée' })),
      'proposals.invalid.unknownCategory'
    )
    await expectInvalid(
      assert,
      create('rule', rule({ merchant_name: '' })),
      'proposals.rule.invalid.name'
    )
    await expectInvalid(assert, create('rule', 'texte'), 'proposals.invalid.input')

    firefly.rules['group:Libellés'] = [
      {
        id: '5',
        attributes: {
          title: 'Picard (paiement PICARD)',
          rule_group_id: 'group:Libellés',
          trigger: 'store-journal',
          active: true,
          strict: true,
          stop_processing: true,
          triggers: [{ type: 'description_contains', value: 'PICARD' }],
          actions: [],
        },
      },
    ]
    const exists = await expectInvalid(
      assert,
      create('rule', rule()),
      'proposals.rule.invalid.exists'
    )
    assert.equal(exists.params.title, 'Picard (paiement PICARD)')
    assert.equal(
      await AiProposal.query()
        .count('* as n')
        .first()
        .then((r) => Number(r?.$extras.n)),
      0
    )
  })

  test('plus de 200 opérations sur 12 mois : trop large', async ({ assert }) => {
    firefly.transactions = Array.from({ length: 201 }, () => tx())
    const error = await expectInvalid(
      assert,
      create('rule', rule()),
      'proposals.rule.invalid.tooBroad'
    )
    assert.equal(error.params.count, 201)
    firefly.transactions = firefly.transactions.slice(1)
    await create('rule', rule())
  })

  test('aperçu : nombre et 5 exemples, libellés nettoyés, libellé brut gardé', async ({
    assert,
  }) => {
    firefly.transactions = [
      ...Array.from({ length: 6 }, (_, i) =>
        tx({ date: `${addDays(today(), -i - 1)}T10:00:00+01:00` })
      ),
      tx({ description: 'Boulangerie' }),
    ]
    const { proposal, message } = await create('rule', rule())
    const payload = proposal.payload as Record<string, any>
    assert.equal(payload.matches, 6)
    assert.lengthOf(payload.examples, 5)
    assert.equal(payload.examples[0].date, addDays(today(), -1))
    assert.notInclude(payload.examples[0].description, 'X1234')
    assert.equal(payload.rawDescription, 'PAIEMENT PAR CARTE X1234 PICARD 12/11')
    assert.deepEqual(payload.budget, { id: '1', name: 'Courses' })
    const [listCall] = firefly.named('listTransactions')
    assert.deepInclude(listCall[1] as object, { type: 'withdrawal', end: today() })

    const fields = fieldsOf(message)
    assert.equal(fields[fr.t('proposals.rule.matches', { days: 365 })], '6')
    assert.include(fields[fr.t('proposals.rule.examples')], fr.money(12.5))
    assert.equal(message.embeds[0].title, fr.t('proposals.rule.title', { name: 'Picard' }))
  })

  test('application : RuleCreator (renommage + budget), appliquée sur 12 mois', async ({
    assert,
  }) => {
    firefly.transactions = [tx()]
    const row = await applied('rule', rule())
    assert.equal(row.status, 'applied')
    const created = firefly.named('createRule').map((c) => c[1] as Rule)
    assert.lengthOf(created, 2)
    assert.equal(created[0].rule_group_id, 'group:Libellés')
    assert.deepEqual(
      created[0].triggers.map((t) => [t.type, t.value]),
      [
        ['description_starts', 'PAIEMENT PAR CARTE'],
        ['description_contains', 'picard'],
      ]
    )
    assert.deepInclude(
      created[0].actions.map((a) => [a.type, a.value]),
      ['set_category', 'Alimentation']
    )
    assert.equal(created[1].rule_group_id, 'group:Budgets')
    assert.deepEqual(created[1].actions[0].value, 'Courses')
    const triggers = firefly.named('triggerRule')
    assert.lengthOf(triggers, 2)
    assert.deepEqual(triggers[0][2], { start: addDays(today(), -365), end: today() })
    assert.include(row.result!.url!, '/rules/edit/')
    assert.lengthOf(notifier.logs, 1)
  })
})

/* ------------------------------------------------------------------ */
/* A3 — classement en lot                                              */
/* ------------------------------------------------------------------ */

test.group('Propositions · A3 classement en lot', (group) => {
  group.each.setup(setup)

  const start = addDays(today(), -30)
  const bulk = (o: Record<string, unknown> = {}) => ({
    start,
    end: today(),
    merchant: 'uber',
    set_budget: 'Transport',
    ...o,
  })
  const uber = (o: Partial<Transaction> = {}) =>
    tx({ description: 'UBER TRIP', destination_name: 'Uber', ...o })

  test('validation : cible, période, noms, vide, plus de 50', async ({ assert }) => {
    firefly.transactions = [uber()]
    await expectInvalid(
      assert,
      create('bulk', bulk({ set_budget: undefined })),
      'proposals.bulk.invalid.nothing'
    )
    await expectInvalid(
      assert,
      create('bulk', bulk({ start: addDays(today(), -367) })),
      'proposals.bulk.invalid.range'
    )
    await expectInvalid(
      assert,
      create('bulk', bulk({ end: start, start: today() })),
      'proposals.bulk.invalid.order'
    )
    await expectInvalid(
      assert,
      create('bulk', bulk({ start: '2026-02-30' })),
      'proposals.bulk.invalid.date'
    )
    await expectInvalid(
      assert,
      create('bulk', bulk({ set_budget: 'Voyages' })),
      'proposals.invalid.unknownBudget'
    )
    await expectInvalid(
      assert,
      create('bulk', bulk({ budget_filter: 'Voyages' })),
      'proposals.invalid.unknownBudget'
    )
    await expectInvalid(
      assert,
      create('bulk', bulk({ merchant: 'bolt' })),
      'proposals.bulk.invalid.empty'
    )
    firefly.transactions = Array.from({ length: 51 }, () => uber())
    const many = await expectInvalid(
      assert,
      create('bulk', bulk()),
      'proposals.bulk.invalid.tooMany'
    )
    assert.equal(many.params.count, 51)
    firefly.transactions = firefly.transactions.slice(1)
    await create('bulk', bulk())
  })

  test('sélection : déjà classées écartées, non classées seulement', ({ assert }) => {
    const target = { budget: { id: '2', name: 'Transport' }, category: null }
    const done = uber({ budget_id: '2', budget_name: 'Transport' })
    const other = uber({ budget_id: '1', budget_name: 'Courses' })
    const free = uber()
    const deposit = uber({ type: 'deposit' })
    const criteria = { start, end: today(), merchant: 'uber', onlyUnclassified: false }
    assert.deepEqual(selectTransactions([done, other, free, deposit], criteria, target), [
      other,
      free,
    ])
    assert.deepEqual(
      selectTransactions([done, other, free], { ...criteria, onlyUnclassified: true }, target),
      [free]
    )
  })

  test('aperçu : état avant → après, 10 lignes puis « et N autres »', async ({ assert }) => {
    firefly.transactions = Array.from({ length: 12 }, () =>
      uber({ budget_id: '1', budget_name: 'Courses' })
    )
    const { proposal, message } = await create('bulk', bulk({ set_category: 'déplacements' }))
    const payload = proposal.payload as Record<string, any>
    assert.lengthOf(payload.items, 12)
    assert.deepInclude(payload.items[0], {
      budget: { id: '1', name: 'Courses' },
      category: null,
      amount: 12.5,
    })
    assert.equal(payload.total, 150)
    const fields = fieldsOf(message)
    const list = fields[fr.t('proposals.bulk.list')]
    assert.include(list, 'Courses / Aucun → Transport / Déplacements')
    assert.include(list, fr.t('proposals.bulk.more', { count: 2 }))
    assert.equal(fields[fr.t('proposals.bulk.count')], '12')
  })

  test('application : modifiée entre-temps ignorée, échec unitaire, le reste appliqué', async ({
    assert,
  }) => {
    const [a, b, c] = [uber(), uber(), uber()]
    firefly.transactions = [a, b, c]
    const proposals = await app.container.make(Proposals)
    const { proposal } = await proposals.create('bulk', bulk({ set_category: 'Déplacements' }), ctx)

    // b reclassée à la main après la proposition, c en erreur côté Firefly.
    firefly.journals.set(b.transaction_journal_id, { ...b, budget_id: '1', budget_name: 'Courses' })
    firefly.failJournals.add(c.transaction_journal_id)
    await proposals.apply(proposal.id, user)

    const row = await AiProposal.findOrFail(proposal.id)
    assert.equal(row.status, 'applied')
    assert.deepEqual(row.result!.data, { applied: 1, skipped: 1, failed: 1 })
    assert.deepEqual(firefly.named('updateJournal'), [
      [
        'updateJournal',
        a.group_id,
        a.transaction_journal_id,
        { budget_id: '2', category_id: '11' },
      ],
    ])
  })

  test('application : tout en échec → proposition en échec', async ({ assert }) => {
    const a = uber()
    firefly.transactions = [a]
    firefly.failJournals.add(a.transaction_journal_id)
    const row = await applied('bulk', bulk())
    assert.equal(row.status, 'failed')
    assert.include(row.result!.error!, '1')
  })
})

/* ------------------------------------------------------------------ */
/* A4 à A7                                                              */
/* ------------------------------------------------------------------ */

test.group('Propositions · A4 budget et A5 limite', (group) => {
  group.each.setup(setup)

  test('A4 : nom, doublon (casse ignorée, inactif compris), bornes de la limite', async ({
    assert,
  }) => {
    await expectInvalid(assert, create('budget', { name: ' ' }), 'proposals.invalid.name')
    await expectInvalid(
      assert,
      create('budget', { name: 'x'.repeat(101) }),
      'proposals.invalid.name'
    )
    await expectInvalid(
      assert,
      create('budget', { name: 'courses' }),
      'proposals.budget.invalid.exists'
    )
    await expectInvalid(
      assert,
      create('budget', { name: 'VIEUX BUDGET' }),
      'proposals.budget.invalid.exists'
    )
    await expectInvalid(
      assert,
      create('budget', { name: 'Vacances', monthly_limit: 0 }),
      'proposals.invalid.amount'
    )
    await expectInvalid(
      assert,
      create('budget', { name: 'Vacances', monthly_limit: 100_000.01 }),
      'proposals.invalid.amount'
    )
    const ok = await create('budget', { name: ' Vacances ', monthly_limit: 100_000 })
    assert.deepEqual(ok.proposal.payload, { name: 'Vacances', monthlyLimit: 100_000 })
  })

  test('A4 : création du budget puis limite du mois courant', async ({ assert }) => {
    const row = await applied('budget', { name: 'Vacances', monthly_limit: 150 })
    assert.equal(row.status, 'applied')
    assert.deepEqual(firefly.named('createBudget'), [
      ['createBudget', { name: 'Vacances', active: true, fire_webhooks: false }],
    ])
    assert.deepEqual(firefly.named('createBudgetLimit'), [
      [
        'createBudgetLimit',
        '42',
        { ...monthPeriod(currentMonth()), amount: '150.00', fire_webhooks: false },
      ],
    ])
    assert.isAbove(catalog.invalidated, 0)
    assert.include(row.result!.url!, '/budgets/show/42')

    firefly.calls = []
    await applied('budget', { name: 'Cadeaux' })
    assert.lengthOf(firefly.named('createBudgetLimit'), 0)
  })

  test('A5 : budget connu, mois courant ou suivant, limite inchangée refusée', async ({
    assert,
  }) => {
    await expectInvalid(
      assert,
      create('budget_limit', { budget: 'Voyages', amount: 200 }),
      'proposals.invalid.unknownBudget'
    )
    const later = nextMonth(nextMonth(currentMonth()))
    await expectInvalid(
      assert,
      create('budget_limit', { budget: 'Courses', amount: 200, month: later }),
      'proposals.budget_limit.invalid.month'
    )
    await expectInvalid(
      assert,
      create('budget_limit', { budget: 'Courses', amount: 0 }),
      'proposals.invalid.amount'
    )
    const period = monthPeriod(currentMonth())
    firefly.limits = [
      {
        id: '9',
        attributes: {
          start: `${period.start}T00:00:00+01:00`,
          end: `${period.end}T23:59:59+01:00`,
          amount: '200',
        },
      },
    ]
    await expectInvalid(
      assert,
      create('budget_limit', { budget: 'Courses', amount: 200 }),
      'proposals.budget_limit.invalid.unchanged'
    )
  })

  test('A5 : limite existante mise à jour, sinon créée ; aperçu avant → après', async ({
    assert,
  }) => {
    const period = monthPeriod(currentMonth())
    firefly.limits = [
      {
        id: '9',
        attributes: {
          start: `${period.start}T00:00:00+01:00`,
          end: `${period.end}T23:59:59+01:00`,
          amount: '150',
        },
      },
    ]
    const { message } = await create('budget_limit', { budget: 'courses', amount: 200 })
    assert.equal(
      fieldsOf(message)[fr.t('proposals.budget_limit.change')],
      `${fr.money(150)} → ${fr.money(200)}`
    )
    await applied('budget_limit', { budget: 'Courses', amount: 210 })
    assert.deepEqual(firefly.named('updateBudgetLimit'), [
      ['updateBudgetLimit', '1', '9', { amount: '210.00', fire_webhooks: false }],
    ])

    firefly.calls = []
    firefly.limits = []
    const month = nextMonth(currentMonth())
    await applied('budget_limit', { budget: 'Transport', amount: 80, month })
    assert.deepEqual(firefly.named('createBudgetLimit'), [
      ['createBudgetLimit', '2', { ...monthPeriod(month), amount: '80.00', fire_webhooks: false }],
    ])
  })
})

test.group('Propositions · A6 catégorie et A7 tirelire', (group) => {
  group.each.setup(setup)

  test('A6 : doublon dans le bot ou dans Firefly ; création via le dépôt du bot', async ({
    assert,
  }) => {
    await expectInvalid(
      assert,
      create('category', { name: 'animaux DU BOT' }),
      'proposals.category.invalid.exists'
    )
    await expectInvalid(
      assert,
      create('category', { name: 'déplacements' }),
      'proposals.category.invalid.exists'
    )
    await expectInvalid(assert, create('category', {}), 'proposals.invalid.name')

    const row = await applied('category', { name: 'Animaux' })
    assert.equal(row.status, 'applied')
    const config = await (await app.container.make(CategoryRepository)).load()
    assert.deepInclude(
      config.categories.map((c) => [c.name, c.kind, c.budget]),
      ['Animaux', 'expense', undefined]
    )
    // Même chemin que /categories add : rien dans Firefly avant /categories sync.
    assert.lengthOf(firefly.named('createCategory'), 0)
  })

  test('A7 : compte d’épargne réglé, date cible, doublon', async ({ assert }) => {
    const piggy = (o: Record<string, unknown> = {}) => ({
      name: 'Voyage Japon',
      target_amount: 3000,
      ...o,
    })
    await expectInvalid(
      assert,
      create('piggy_bank', piggy({ target_amount: 0 })),
      'proposals.invalid.amount'
    )
    await expectInvalid(
      assert,
      create('piggy_bank', piggy({ target_date: today() })),
      'proposals.piggy_bank.invalid.dateRange'
    )
    await expectInvalid(
      assert,
      create('piggy_bank', piggy({ target_date: addDays(today(), 3660) })),
      'proposals.piggy_bank.invalid.dateRange'
    )
    await expectInvalid(
      assert,
      create('piggy_bank', piggy({ account: 'Compte courant' })),
      'proposals.piggy_bank.invalid.account'
    )
    firefly.piggyBanks = [{ id: '1', attributes: { name: 'VOYAGE japon' } }]
    await expectInvalid(
      assert,
      create('piggy_bank', piggy()),
      'proposals.piggy_bank.invalid.exists'
    )
    firefly.piggyBanks = []

    const { proposal } = await create('piggy_bank', piggy())
    assert.deepInclude(proposal.payload as object, { account: { id: '8', name: 'Livret A' } })
    const ldds = await create('piggy_bank', piggy({ account: 'ldds' }))
    assert.deepInclude(ldds.proposal.payload as object, { account: { id: '9', name: 'LDDS' } })

    await settings.set('savingsAccounts', [])
    await expectInvalid(
      assert,
      create('piggy_bank', piggy()),
      'proposals.piggy_bank.invalid.noSavings'
    )
    assert.equal(checkTargetDate(addDays(today(), 1)), addDays(today(), 1))
  })

  test('A7 : création de la tirelire (date de début aujourd’hui, 0 versé)', async ({ assert }) => {
    const target = addDays(today(), 200)
    const row = await applied('piggy_bank', {
      name: 'Voyage Japon',
      target_amount: 3000,
      target_date: target,
    })
    assert.equal(row.status, 'applied')
    assert.deepEqual(firefly.named('createPiggyBank'), [
      [
        'createPiggyBank',
        {
          name: 'Voyage Japon',
          accounts: [{ id: '8', account_id: '8', current_amount: '0' }],
          target_amount: '3000.00',
          start_date: today(),
          target_date: target,
        },
      ],
    ])
    assert.include(row.result!.url!, '/piggy-banks/show/55')
  })
})

/* ------------------------------------------------------------------ */
/* Outils de proposition dans /advice                                  */
/* ------------------------------------------------------------------ */

type Block = Record<string, unknown>
const thinking: Block = { type: 'thinking', thinking: '', signature: 'sig' }
const toolUse = (id: string, name: string, input: Record<string, unknown>): Block => ({
  type: 'tool_use',
  id,
  name,
  input,
})
const textBlock = (text: string): Block => ({ type: 'text', text })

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

const io: ConversationIO = {
  send: async () => {},
  sendTyping: async () => {},
  react: async () => {},
}

const followUp = (content: string): ThreadMessage => ({
  threadId: THREAD,
  authorId: '100000000000000004',
  authorIsBot: false,
  access: 'actor',
  content,
  mentionsBot: false,
  botUserId: '300000000000000003',
  messageContent: true,
})

test.group('Propositions · outils /advice', (group) => {
  let requests: Record<string, any>[]

  const useAi = (script: { content: Block[]; stop: string }[]) => {
    const fake = fakeAnthropic(script)
    requests = fake.requests
    const ai = new AiClient({ settings, notifier: {} as Notifier, client: fake.client })
    app.container.swap(AiClient, () => ai)
  }

  group.each.setup(setup)

  const openThread = () =>
    AdviceThread.create({
      threadId: THREAD,
      channelId: '800000000000000001',
      userId: owner.id,
      status: 'open',
      exchanges: 1,
      messages: [
        { role: 'user', content: '<question>\nOù je dépense trop ?\n</question>' },
        { role: 'assistant', content: [{ type: 'text', text: 'En courses.' }] },
      ],
      closedNoticeSent: false,
      lastActivityAt: DateTime.now(),
      promptVersion: PROMPT_VERSION,
    })

  test('définitions : schémas sans contraintes non supportées, outils à la fin', ({ assert }) => {
    const names = ALL_ADVICE_TOOLS.map((t) => t.name)
    assert.deepEqual(
      names.slice(-PROPOSAL_TOOLS.length),
      PROPOSAL_TOOLS.map((t) => t.name)
    )
    const json = JSON.stringify(PROPOSAL_TOOLS)
    for (const keyword of ['minLength', 'maxLength', 'maximum', 'minimum', 'format', 'maxItems']) {
      assert.notInclude(json, `"${keyword}"`)
    }
    for (const tool of PROPOSAL_TOOLS) assert.include(tool.description!, 'PROPOSAL')
  })

  test('propose_* : carte publiée dans le fil, tool_result en attente', async ({ assert }) => {
    await openThread()
    useAi([
      {
        content: [
          thinking,
          toolUse('tu_1', 'propose_budget', { name: 'Vacances', monthly_limit: 150 }),
        ],
        stop: 'tool_use',
      },
      { content: [textBlock('Clique sur ✅ pour créer le budget.')], stop: 'end_turn' },
    ])
    const advice = await app.container.make(Advice)
    await advice.onMessage(followUp('Crée un budget Vacances à 150 €'), io)

    assert.lengthOf(notifier.posted, 1)
    assert.equal(notifier.posted[0].channelId, THREAD)
    const row = await AiProposal.firstOrFail()
    assert.equal(row.kind, 'budget')
    assert.equal(row.threadId, THREAD)
    assert.equal(row.createdBy, '100000000000000004')
    assert.equal(row.status, 'pending')
    assert.lengthOf(firefly.named('createBudget'), 0)

    const result = requests[1].messages.at(-1).content[0]
    assert.equal(result.tool_use_id, 'tu_1')
    assert.isUndefined(result.is_error)
    assert.deepEqual(JSON.parse(result.content), {
      proposal_id: row.id,
      status: 'pending',
      summary: fr.t('proposals.budget.summaryLimit', { name: 'Vacances', amount: fr.money(150) }),
    })
  })

  test('proposition refusée par le bot : is_error avec le message traduit', async ({ assert }) => {
    useAi([
      {
        content: [toolUse('tu_1', 'propose_budget_limit', { budget: 'Voyages', amount: 50 })],
        stop: 'tool_use',
      },
      { content: [textBlock('Ce budget n’existe pas.')], stop: 'end_turn' },
    ])
    const advice = await app.container.make(Advice)
    await advice.converse([], 'Q', fr, ctx)
    const result = requests[1].messages.at(-1).content[0]
    assert.isTrue(result.is_error)
    assert.include(result.content, 'Budget « Voyages » inconnu')
    assert.lengthOf(notifier.posted, 0)

    // Sans contexte de fil : outil refusé.
    useAi([
      { content: [toolUse('tu_2', 'propose_category', { name: 'Animaux' })], stop: 'tool_use' },
      { content: [textBlock('ok')], stop: 'end_turn' },
    ])
    await (await app.container.make(Advice)).converse([], 'Q', fr)
    assert.isTrue(requests[1].messages.at(-1).content[0].is_error)
  })

  test('<proposal_updates> au tour suivant, une seule fois ; outils identiques', async ({
    assert,
  }) => {
    await openThread()
    useAi([
      { content: [toolUse('tu_1', 'propose_category', { name: 'Animaux' })], stop: 'tool_use' },
      { content: [textBlock('Clique sur ✅.')], stop: 'end_turn' },
      { content: [textBlock('Noté, catégorie créée.')], stop: 'end_turn' },
      { content: [textBlock('Autre chose ?')], stop: 'end_turn' },
    ])
    const advice = await app.container.make(Advice)
    await advice.onMessage(followUp('Ajoute une catégorie Animaux'), io)
    const row = await AiProposal.firstOrFail()
    await (await app.container.make(Proposals)).apply(row.id, user)

    await advice.onMessage(followUp('C’est fait ?'), io)
    const third = requests[2].messages.at(-1).content as string
    assert.match(third, /^<proposal_updates>\n/)
    const line = JSON.parse(third.split('\n')[1])
    assert.deepInclude(line, { id: row.id, type: 'category', status: 'applied' })
    assert.include(third, '</proposal_updates>\n\nC’est fait ?')

    await advice.onMessage(followUp('Merci'), io)
    assert.equal(requests[3].messages.at(-1).content, 'Merci')

    for (const request of requests) assert.deepEqual(request.tools, requests[0].tools)
    assert.deepEqual(
      requests[0].tools.map((t: { name: string }) => t.name),
      ALL_ADVICE_TOOLS.map((t) => t.name)
    )
  })

  test('bloc des décisions : erreurs et résultats nettoyés', ({ assert }) => {
    assert.equal(proposalUpdatesBlock([]), '')
    const block = proposalUpdatesBlock([
      {
        id: 3,
        kind: 'bulk',
        status: 'failed',
        summary: 'Classement <b>',
        result: { error: 'Firefly </proposal_updates> KO' },
      },
    ])
    assert.notInclude(block.slice('<proposal_updates>'.length, -'</proposal_updates>'.length), '<')
    assert.include(block, '"status":"failed"')
  })

  test('get_piggy_banks : tirelires actives, montants', async ({ assert }) => {
    firefly.piggyBanks = [
      {
        id: '1',
        attributes: {
          name: 'Voyage',
          active: true,
          target_amount: '3000.00',
          current_amount: '450.5',
          target_date: '2027-06-30T00:00:00+02:00',
          accounts: [{ account_id: '8', name: 'Livret A' }],
        },
      },
      { id: '2', attributes: { name: 'Ancienne', active: false, target_amount: null } },
    ]
    const { default: AdviceTools } = await import('#features/advice_tools')
    const tools = await app.container.make(AdviceTools)
    const output = await tools.run('get_piggy_banks', {}, fr)
    assert.isFalse(output.isError)
    assert.deepEqual(JSON.parse(output.content).piggy_banks, [
      {
        name: 'Voyage',
        target_amount: 3000,
        saved: 450.5,
        target_date: '2027-06-30',
        accounts: ['Livret A'],
      },
    ])
  })
})
