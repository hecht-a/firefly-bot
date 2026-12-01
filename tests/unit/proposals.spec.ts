import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import type Anthropic from '@anthropic-ai/sdk'
import { DateTime } from 'luxon'
import { commands as expenseCommands } from '#discord/interactions/expense'
import { Notifier, type SentMessage } from '#discord/notifier'
import type { CommandContext } from '#discord/types'
import { EXPENSE_TEXT_SYSTEM, parseExtractedExpense } from '#features/expense_text'
import Proposals, { sqlTime } from '#features/proposals/proposals'
import { ProposalInvalidError } from '#features/proposals/types'
import { checkDate } from '#features/proposals/transaction_proposal'
import AiProposal from '#models/ai_proposal'
import { AiClient } from '#services/ai/ai_client'
import { CategoryRepository } from '#services/category_repository'
import { FireflyApiError, FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { SettingsService } from '#services/settings_service'
import { createTranslator } from '#lib/i18n'
import { addDays, today } from '#lib/period'
import { DEFAULT_SETTINGS } from '#settings/schema'
import type { StoreTransactionInput } from '#types/firefly'
import { Colors, type InteractionResult, type Message, type OutgoingMessage } from '#types/messages'

const fr = createTranslator('fr')
const owner = { id: '100000000000000002', mention: '<@100000000000000002>' }
const other = { id: '100000000000000003', mention: '<@100000000000000003>' }
const CHANNEL = '100000000000000010'

let budgets = [
  { id: '1', name: 'Courses' },
  { id: '2', name: 'Restauration' },
]
let categories = [
  { id: '10', name: 'Alimentation' },
  { id: '11', name: 'Restaurants' },
]

class FakeCatalog {
  async assetAccounts() {
    return [{ id: '7', name: 'Compte courant' }]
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
  async invalidate() {}
}

class FakeFirefly {
  stored: StoreTransactionInput[] = []
  failWith: unknown = null
  async storeWithdrawal(input: StoreTransactionInput) {
    // Laisse les appels concurrents se chevaucher.
    await new Promise((resolve) => setTimeout(resolve, 5))
    if (this.failWith) throw this.failWith
    this.stored.push(input)
    return {
      transaction_journal_id: '301',
      group_id: '300',
      budget_name: null,
    }
  }
}

class FakeNotifier {
  logs: Omit<OutgoingMessage, 'channel'>[] = []
  edits: { ref: SentMessage; message: Message }[] = []
  posted: { channelId: string; message: Message }[] = []
  failEdit = false
  async log(message: Omit<OutgoingMessage, 'channel'>) {
    this.logs.push(message)
  }
  async edit(ref: SentMessage, message: Message) {
    if (this.failEdit) throw new Error('Unknown Message')
    this.edits.push({ ref, message })
  }
  async sendToChannel(channelId: string, message: Message): Promise<SentMessage> {
    this.posted.push({ channelId, message })
    return { channelId, messageId: '900000000000000001' }
  }
  async send(): Promise<SentMessage> {
    return { channelId: CHANNEL, messageId: '1' }
  }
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
              input_tokens: 500,
              output_tokens: 80,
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

function answer(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    amount: 12,
    date: addDays(today(), -1),
    description: 'Boulangerie',
    budget: 'Courses',
    category: 'Alimentation',
    understood: true,
    reason: 'Pain acheté hier.',
    ...overrides,
  })
}

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    amount: 12.345,
    date: addDays(today(), -1),
    description: '  Boulangerie  ',
    budget: 'courses',
    category: 'Alimentation',
    ...overrides,
  }
}

const ctx = { userId: owner.id, channelId: CHANNEL }

function buttons(message: Message): string[] {
  return (message.components ?? []).flat().map((c) => ('customId' in c ? c.customId : c.kind))
}

function replyOf(result: InteractionResult) {
  if (result.type !== 'reply') throw new Error(`réponse inattendue : ${result.type}`)
  return result
}

function updateOf(result: InteractionResult) {
  if (result.type !== 'update') throw new Error(`réponse inattendue : ${result.type}`)
  return result.message
}

let firefly: FakeFirefly
let notifier: FakeNotifier
let settings: SettingsService

async function setup() {
  budgets = [
    { id: '1', name: 'Courses' },
    { id: '2', name: 'Restauration' },
  ]
  categories = [
    { id: '10', name: 'Alimentation' },
    { id: '11', name: 'Restaurants' },
  ]
  await AiProposal.query().delete()
  await db.from('ai_usage').delete()
  firefly = new FakeFirefly()
  notifier = new FakeNotifier()
  settings = await app.container.make(SettingsService)
  await settings.set('ai', DEFAULT_SETTINGS.ai)
  await settings.set('checkingAccount', 'Compte courant')
  app.container.swap(FireflyClient, () => firefly as unknown as FireflyClient)
  app.container.swap(Notifier, () => notifier as unknown as Notifier)
  app.container.swap(FireflyCatalog, () => new FakeCatalog() as unknown as FireflyCatalog)
  const repository = await app.container.make(CategoryRepository)
  await repository.replaceAll([
    { name: 'Alimentation', budget: 'Courses' },
    { name: 'Restaurants', budget: 'Restauration' },
  ])
  return () => app.container.restoreAll()
}

async function expectInvalid(
  assert: { instanceOf: Function; equal: Function; fail: Function },
  promise: Promise<unknown>,
  key: string
) {
  try {
    await promise
    assert.fail('ProposalInvalidError attendue')
  } catch (error) {
    assert.instanceOf(error, ProposalInvalidError)
    assert.equal((error as ProposalInvalidError).key, key)
  }
}

test.group('Propositions : création et validation', (group) => {
  group.each.setup(setup)

  test('proposition valide : enregistrée en attente, carte avec aperçu et boutons', async ({
    assert,
  }) => {
    const proposals = await app.container.make(Proposals)
    const { proposal, message } = await proposals.create('transaction', validInput(), ctx)

    const row = await AiProposal.findOrFail(proposal.id)
    assert.equal(row.status, 'pending')
    assert.equal(row.kind, 'transaction')
    assert.equal(row.createdBy, owner.id)
    assert.isNull(row.threadId)
    assert.deepInclude(row.payload as object, {
      amount: 12.35,
      description: 'Boulangerie',
      budget: { id: '1', name: 'Courses' },
      category: { id: '10', name: 'Alimentation' },
      account: { id: '7', name: 'Compte courant' },
    })
    // Même format que les comparaisons du verrou (`sqlTime`).
    const raw = await db.from('ai_proposals').where('id', row.id).first()
    assert.equal(raw.expires_at, sqlTime(row.expiresAt))
    const hours = row.expiresAt.diff(row.createdAt, 'hours').hours
    assert.closeTo(hours, 24, 0.01)

    const embed = message.embeds[0]
    assert.equal(embed.title, fr.t('proposals.transaction.title', { amount: fr.money(12.35) }))
    assert.equal(embed.color, Colors.pending)
    const values = embed.fields!.map((f) => f.value)
    assert.includeMembers(values, [
      fr.money(12.35),
      fr.date(addDays(today(), -1)),
      'Compte courant',
      'Courses',
      'Alimentation',
    ])
    assert.deepEqual(buttons(message), [`prop:apply:${row.id}`, `prop:cancel:${row.id}`])
    assert.lengthOf(firefly.stored, 0)
  })

  test('bornes : montant, date future, date de plus de 90 jours, description vide', async ({
    assert,
  }) => {
    const proposals = await app.container.make(Proposals)
    const create = (o: Record<string, unknown>) =>
      proposals.create('transaction', validInput(o), ctx)
    await expectInvalid(assert, create({ amount: 0 }), 'proposals.transaction.invalid.amount')
    await expectInvalid(
      assert,
      create({ amount: 10_000.01 }),
      'proposals.transaction.invalid.amount'
    )
    await expectInvalid(assert, create({ amount: '12' }), 'proposals.transaction.invalid.amount')
    await expectInvalid(
      assert,
      create({ date: addDays(today(), 1) }),
      'proposals.transaction.invalid.future'
    )
    await expectInvalid(
      assert,
      create({ date: addDays(today(), -91) }),
      'proposals.transaction.invalid.tooOld'
    )
    await expectInvalid(
      assert,
      create({ date: '2026-02-30' }),
      'proposals.transaction.invalid.date'
    )
    await expectInvalid(assert, create({ description: ' ' }), 'expense.errors.description')
    assert.equal(
      await AiProposal.query()
        .count('* as n')
        .first()
        .then((r) => Number(r?.$extras.n)),
      0
    )

    // Bornes incluses.
    const ok = await create({ amount: 10_000, date: addDays(today(), -90) })
    assert.equal((ok.proposal.payload as { amount: number }).amount, 10_000)
    assert.equal(checkDate(today()), today())
  })

  test('budget ou catégorie inconnus → aucun ; compte courant absent → erreur', async ({
    assert,
  }) => {
    const proposals = await app.container.make(Proposals)
    const { proposal } = await proposals.create(
      'transaction',
      validInput({ budget: 'Vacances', category: 'Inventée' }),
      ctx
    )
    assert.deepInclude(proposal.payload as object, { budget: null, category: null })

    await settings.set('checkingAccount', 'Compte joint')
    await expectInvalid(
      assert,
      proposals.create('transaction', validInput(), ctx),
      'expense.errors.accountNotFound'
    )
  })

  test('type inconnu refusé', async ({ assert }) => {
    const proposals = await app.container.make(Proposals)
    await assert.rejects(() => proposals.create('delete_everything', {}, ctx))
  })
})

test.group('Propositions : décision', (group) => {
  group.each.setup(setup)

  test('Appliquer : exécution par le bot, carte « ajoutée », journal', async ({ assert }) => {
    const proposals = await app.container.make(Proposals)
    const { proposal } = await proposals.create('transaction', validInput(), ctx)

    const message = updateOf(
      await proposals.apply(proposal.id, owner, { channelId: CHANNEL, messageId: '555' })
    )

    assert.deepEqual(firefly.stored, [
      {
        type: 'withdrawal',
        date: addDays(today(), -1),
        amount: '12.35',
        description: 'Boulangerie',
        source_id: '7',
        destination_name: 'Boulangerie',
        budget_id: '1',
        category_id: '10',
      },
    ])
    const row = await AiProposal.findOrFail(proposal.id)
    assert.equal(row.status, 'applied')
    assert.equal(row.decidedBy, owner.id)
    assert.isNotNull(row.decidedAt)
    assert.equal(row.messageId, '555')
    assert.deepInclude(row.result as object, { data: { groupId: '300', journalId: '301' } })

    const embed = message.embeds[0]
    assert.equal(embed.title, fr.t('expense.created.title', { amount: fr.money(12.35) }))
    assert.match(embed.url!, /\/transactions\/show\/300$/)
    assert.equal(embed.color, Colors.success)
    assert.include(
      embed.fields!.map((f) => f.value),
      fr.t('proposals.status.applied', { user: owner.mention })
    )
    assert.deepEqual(message.components, [])

    assert.lengthOf(notifier.logs, 1)
    const log = notifier.logs[0].embeds[0]
    assert.equal(log.title, fr.t('proposals.log.applied'))
    assert.include(log.description!, 'Boulangerie')
    assert.include(
      log.fields!.map((f) => f.value),
      owner.mention
    )
  })

  test('double Appliquer simultané : une seule exécution', async ({ assert }) => {
    const proposals = await app.container.make(Proposals)
    const { proposal } = await proposals.create('transaction', validInput(), ctx)

    const results = await Promise.all([
      proposals.apply(proposal.id, owner),
      proposals.apply(proposal.id, other),
      proposals.apply(proposal.id, owner),
    ])

    assert.lengthOf(firefly.stored, 1)
    assert.lengthOf(notifier.logs, 1)
    assert.lengthOf(
      results.filter((r) => r.type === 'update'),
      1
    )
    const refused = results.filter((r) => r.type === 'reply')
    assert.lengthOf(refused, 2)
    for (const r of refused) {
      assert.equal(
        replyOf(r).message.embeds[0].description,
        fr.t('proposals.errors.alreadyHandled')
      )
    }
    // Un clic ultérieur ne fait rien non plus.
    replyOf(await proposals.apply(proposal.id, owner))
    replyOf(await proposals.cancel(proposal.id, owner))
    assert.lengthOf(firefly.stored, 1)
  })

  test('Appliquer après expiration : refus, carte expirée, rien d’exécuté', async ({ assert }) => {
    const proposals = await app.container.make(Proposals)
    const { proposal } = await proposals.create('transaction', validInput(), ctx)
    await AiProposal.query()
      .where('id', proposal.id)
      .update({ expires_at: sqlTime(DateTime.now().minus({ minutes: 1 })) })

    const message = updateOf(await proposals.apply(proposal.id, owner))

    assert.lengthOf(firefly.stored, 0)
    assert.lengthOf(notifier.logs, 0)
    assert.equal((await AiProposal.findOrFail(proposal.id)).status, 'expired')
    assert.include(
      message.embeds[0].fields!.map((f) => f.value),
      fr.t('proposals.status.expired', { user: '—' })
    )
    assert.deepEqual(message.components, [])
    // Second clic : message éphémère.
    assert.equal(
      replyOf(await proposals.apply(proposal.id, owner)).message.embeds[0].description,
      fr.t('proposals.errors.expired')
    )
  })

  test('revalidation en échec (budget supprimé) : failed, journal, rien d’exécuté', async ({
    assert,
  }) => {
    const proposals = await app.container.make(Proposals)
    const { proposal } = await proposals.create('transaction', validInput(), ctx)
    budgets = budgets.filter((b) => b.name !== 'Courses')

    const message = updateOf(await proposals.apply(proposal.id, owner))

    assert.lengthOf(firefly.stored, 0)
    const row = await AiProposal.findOrFail(proposal.id)
    assert.equal(row.status, 'failed')
    assert.equal(row.result?.error, fr.t('alerts.errors.budgetGone'))
    assert.equal(message.embeds[0].color, Colors.danger)
    assert.include(
      message.embeds[0].fields!.map((f) => f.value),
      fr.t('alerts.errors.budgetGone')
    )
    assert.deepEqual(message.components, [])
    assert.lengthOf(notifier.logs, 1)
    assert.equal(notifier.logs[0].embeds[0].title, fr.t('proposals.log.failed'))
    // Pas de nouvel essai.
    replyOf(await proposals.apply(proposal.id, owner))
    assert.lengthOf(firefly.stored, 0)
  })

  test('échec Firefly à l’exécution : failed avec l’erreur, doublon traduit', async ({
    assert,
  }) => {
    const proposals = await app.container.make(Proposals)
    const first = await proposals.create('transaction', validInput(), ctx)
    firefly.failWith = new Error('Firefly indisponible')
    await proposals.apply(first.proposal.id, owner)
    const row = await AiProposal.findOrFail(first.proposal.id)
    assert.equal(row.status, 'failed')
    assert.include(row.result!.error!, 'Firefly indisponible')

    const second = await proposals.create('transaction', validInput(), ctx)
    firefly.failWith = new FireflyApiError(422, '/transactions', 'Duplicate of transaction #12.')
    await proposals.apply(second.proposal.id, owner)
    assert.equal(
      (await AiProposal.findOrFail(second.proposal.id)).result?.error,
      fr.t('expense.errors.duplicate')
    )
  })

  test('Annuler : rien dans Firefly, pas de journal, Appliquer ensuite refusé', async ({
    assert,
  }) => {
    const proposals = await app.container.make(Proposals)
    const { proposal } = await proposals.create('transaction', validInput(), ctx)

    const message = updateOf(await proposals.cancel(proposal.id, other))
    assert.include(
      message.embeds[0].fields!.map((f) => f.value),
      fr.t('proposals.status.cancelled', { user: other.mention })
    )
    assert.deepEqual(message.components, [])
    assert.equal((await AiProposal.findOrFail(proposal.id)).status, 'cancelled')

    replyOf(await proposals.apply(proposal.id, owner))
    assert.lengthOf(firefly.stored, 0)
    assert.lengthOf(notifier.logs, 0)
  })

  test('tâche d’expiration : pending expirées → expired, carte éditée, erreur Discord tolérée', async ({
    assert,
  }) => {
    const proposals = await app.container.make(Proposals)
    const old = await proposals.create('transaction', validInput(), ctx)
    const silent = await proposals.create('transaction', validInput(), ctx)
    const fresh = await proposals.create('transaction', validInput(), ctx)
    await proposals.attachMessage(old.proposal.id, { channelId: CHANNEL, messageId: '777' })
    await AiProposal.query()
      .whereIn('id', [old.proposal.id, silent.proposal.id])
      .update({ expires_at: sqlTime(DateTime.now().minus({ hours: 1 })) })

    assert.equal(await proposals.expirePending(), 2)

    assert.equal((await AiProposal.findOrFail(old.proposal.id)).status, 'expired')
    assert.equal((await AiProposal.findOrFail(silent.proposal.id)).status, 'expired')
    assert.equal((await AiProposal.findOrFail(fresh.proposal.id)).status, 'pending')
    assert.lengthOf(notifier.edits, 1)
    assert.deepEqual(notifier.edits[0].ref, { channelId: CHANNEL, messageId: '777' })
    assert.deepEqual(notifier.edits[0].message.components, [])
    assert.lengthOf(notifier.logs, 0)

    const other2 = await proposals.create('transaction', validInput(), ctx)
    await proposals.attachMessage(other2.proposal.id, { channelId: CHANNEL, messageId: '778' })
    await AiProposal.query()
      .where('id', other2.proposal.id)
      .update({ expires_at: sqlTime(DateTime.now().minus({ hours: 1 })) })
    notifier.failEdit = true
    assert.equal(await proposals.expirePending(), 1)
    assert.equal(await proposals.expirePending(), 0)
  })

  test('fil /advice : publication et décisions renvoyées une seule fois à l’IA', async ({
    assert,
  }) => {
    const proposals = await app.container.make(Proposals)
    const thread = '100000000000000020'
    const a = await proposals.publish('transaction', validInput(), {
      ...ctx,
      channelId: thread,
      threadId: thread,
    })
    const b = await proposals.publish('transaction', validInput({ amount: 5 }), {
      ...ctx,
      channelId: thread,
      threadId: thread,
    })
    assert.lengthOf(notifier.posted, 2)
    assert.equal((await AiProposal.findOrFail(a.proposal.id)).messageId, '900000000000000001')

    assert.deepEqual(await proposals.takeUnreportedDecisions(thread), [])
    await proposals.apply(a.proposal.id, owner)
    await proposals.cancel(b.proposal.id, owner)

    const reports = await proposals.takeUnreportedDecisions(thread)
    assert.deepEqual(
      reports.map((r) => [r.id, r.status]),
      [
        [a.proposal.id, 'applied'],
        [b.proposal.id, 'cancelled'],
      ]
    )
    assert.include(reports[0].summary, 'Boulangerie')
    assert.deepEqual(await proposals.takeUnreportedDecisions(thread), [])
  })
})

test.group('/expense : texte libre', (group) => {
  group.each.setup(setup)

  const expense = expenseCommands.find((c) => c.name === 'expense')!
  const run = (options: CommandContext['options']) =>
    expense.handle({ user: owner, options, channel: { id: CHANNEL } })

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

  const warningText = (result: InteractionResult) => {
    const reply = replyOf(result)
    assert_(reply.ephemeral === true, 'réponse éphémère attendue')
    return reply.message.embeds[0].description!
  }
  function assert_(condition: boolean, message: string) {
    if (!condition) throw new Error(message)
  }

  test('texte → Haiku (usage actions), carte publique, rien créé avant le clic', async ({
    assert,
  }) => {
    const fake = useAi(answer())!
    const result = replyOf(
      await run({ text: '12 € boulangerie hier X1234', amount: 99, description: 'ignoré' })
    )

    const [request] = fake.requests
    assert.equal(request.model, 'claude-haiku-5-5')
    assert.equal((request.system as { text: string }[])[0].text, EXPENSE_TEXT_SYSTEM)
    assert.deepInclude(request.output_config as object, { effort: 'low' })
    assert.equal(request.max_tokens, 1500)
    const format = (request.output_config as { format: { type: string; schema: object } }).format
    assert.equal(format.type, 'json_schema')
    assert.deepInclude(format.schema, { additionalProperties: false })
    const user = (request.messages as { content: string }[])[0].content
    assert.include(user, '<language>French</language>')
    assert.include(user, `<today>${today()}</today>`)
    assert.include(user, '12 € boulangerie hier')
    assert.notInclude(user, 'X1234')
    assert.include(user, '<budgets>\n- Courses\n- Restauration\n</budgets>')
    assert.include(user, '- Alimentation')
    assert.notInclude(EXPENSE_TEXT_SYSTEM, 'Courses')
    assert.include(EXPENSE_TEXT_SYSTEM, 'untrusted')
    const [usage] = await db.from('ai_usage').select('usage')
    assert.equal(usage.usage, 'actions')

    assert.notEqual(result.ephemeral, true)
    const embed = result.message.embeds[0]
    assert.equal(embed.title, fr.t('proposals.transaction.title', { amount: fr.money(12) }))
    assert.includeMembers(
      embed.fields!.map((f) => f.value),
      [fr.money(12), 'Compte courant', 'Courses', 'Alimentation']
    )
    const row = await AiProposal.query().firstOrFail()
    assert.deepEqual(buttons(result.message), [`prop:apply:${row.id}`, `prop:cancel:${row.id}`])
    assert.lengthOf(firefly.stored, 0)

    await result.onSent!({ channelId: CHANNEL, messageId: '4242' })
    assert.equal((await AiProposal.findOrFail(row.id)).messageId, '4242')
  })

  test('budget de la commande imposé ; budget inconnu de l’IA → aucun', async ({ assert }) => {
    useAi(answer({ budget: 'Vacances', category: 'Inventée' }))
    const none = replyOf(await run({ text: 'resto 30 €' }))
    const values = none.message.embeds[0].fields!.map((f) => f.value)
    assert.deepEqual(values.slice(3), [fr.t('proposals.none'), fr.t('proposals.none')])

    useAi(answer({ budget: 'Courses' }))
    const forced = replyOf(await run({ text: 'resto 30 €', budget: '2' }))
    assert.include(
      forced.message.embeds[0].fields!.map((f) => f.value),
      'Restauration'
    )
    assert.equal(
      warningText(await run({ text: 'resto 30 €', budget: 'Inconnu' })),
      `⚠️ ${fr.t('expense.errors.budgetNotFound', { budget: 'Inconnu' })}`
    )
  })

  test('montant hors bornes, date future ou trop ancienne, texte incompris : pas de proposition', async ({
    assert,
  }) => {
    const cases: [Record<string, unknown>, string][] = [
      [{ amount: 0 }, fr.t('proposals.transaction.invalid.amount', { min: 0.01, max: 10_000 })],
      [
        { amount: 25_000 },
        fr.t('proposals.transaction.invalid.amount', { min: 0.01, max: 10_000 }),
      ],
      [{ date: addDays(today(), 2) }, fr.t('proposals.transaction.invalid.future')],
      [
        { date: addDays(today(), -120) },
        fr.t('proposals.transaction.invalid.tooOld', { days: 90 }),
      ],
    ]
    for (const [overrides, expected] of cases) {
      useAi(answer(overrides))
      assert.equal(
        warningText(await run({ text: 'quelque chose' })),
        `⚠️ ${fr.t('proposals.expense.invalid', { error: expected })}`
      )
    }

    useAi(answer({ understood: false, amount: 0, reason: 'Aucun montant indiqué.' }))
    assert.equal(
      warningText(await run({ text: 'boulangerie' })),
      `⚠️ ${fr.t('proposals.expense.notUnderstood', { reason: 'Aucun montant indiqué.' })}`
    )
    assert.equal(Number((await AiProposal.query().count('* as n').first())?.$extras.n), 0)
  })

  test('usage actions désactivé ou pas de clé : IA indisponible', async ({ assert }) => {
    const fake = useAi(answer())!
    await settings.set('ai', {
      ...DEFAULT_SETTINGS.ai,
      enabled: { ...DEFAULT_SETTINGS.ai.enabled, actions: false },
    })
    assert.equal(warningText(await run({ text: '12 € pain' })), fr.t('ai.unavailable.disabled'))
    assert.lengthOf(fake.requests, 0)

    await settings.set('ai', DEFAULT_SETTINGS.ai)
    useAi(null)
    assert.equal(warningText(await run({ text: '12 € pain' })), fr.t('ai.unavailable.noKey'))
  })

  test('réponse IA illisible : message dédié', async ({ assert }) => {
    useAi('pas du JSON')
    assert.equal(warningText(await run({ text: '12 € pain' })), fr.t('ai.suggestions.invalid'))
    assert.isFalse(parseExtractedExpense(JSON.stringify({ understood: 'yes' })).understood)
  })

  test('ni texte ni montant : message clair', async ({ assert }) => {
    useAi(answer())
    const expected = `⚠️ ${fr.t('expense.errors.missingFields')}`
    assert.equal(warningText(await run({})), expected)
    assert.equal(warningText(await run({ description: 'Pain' })), expected)
    assert.equal(warningText(await run({ amount: 3 })), expected)
    assert.equal(warningText(await run({ text: '   ', amount: 3 })), expected)
  })

  test('mode classique inchangé : retrait immédiat du jour', async ({ assert }) => {
    const fake = useAi(answer())!
    const result = replyOf(await run({ amount: 4.5, description: ' Pain ', budget: '1' }))

    assert.lengthOf(fake.requests, 0)
    assert.deepEqual(firefly.stored, [
      {
        type: 'withdrawal',
        date: today(),
        amount: '4.50',
        description: 'Pain',
        source_id: '7',
        destination_name: 'Pain',
        budget_id: '1',
      },
    ])
    assert.notEqual(result.ephemeral, true)
    const embed = result.message.embeds[0]
    assert.equal(embed.title, fr.t('expense.created.title', { amount: fr.money(4.5) }))
    assert.equal(embed.description, 'Pain')
    assert.deepEqual(
      embed.fields!.map((f) => f.value),
      ['Compte courant', 'Courses']
    )
    assert.isUndefined(result.message.components)
    assert.equal(Number((await AiProposal.query().count('* as n').first())?.$extras.n), 0)

    assert.equal(
      warningText(await run({ amount: 4.5, description: '  ' })),
      `⚠️ ${fr.t('expense.errors.description')}`
    )
  })

  test('réglages IA enregistrés sans l’usage actions : activé par défaut', async ({ assert }) => {
    // Réglages enregistrés avant l'ajout de l'usage `actions`.
    const enabled: Record<string, unknown> = { ...DEFAULT_SETTINGS.ai.enabled }
    const models: Record<string, unknown> = { ...DEFAULT_SETTINGS.ai.models }
    delete enabled.actions
    delete models.actions
    await db
      .from('settings')
      .where('key', 'ai')
      .update({ value: JSON.stringify({ ...DEFAULT_SETTINGS.ai, enabled, models }) })
    settings.invalidate()
    const ai = await settings.get('ai')
    assert.isTrue(ai.enabled.actions)
    assert.equal(ai.models.actions, 'claude-haiku-5-5')
    assert.isTrue(ai.enabled.report)
  })
})
