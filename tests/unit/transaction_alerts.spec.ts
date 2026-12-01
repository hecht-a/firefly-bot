import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import TransactionAlerts, { classify } from '#features/transaction_alerts'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { Notifier, type SentMessage } from '#discord/notifier'
import SeenJournal from '#models/seen_journal'
import AlertMessage from '#models/alert_message'
import { CategoryRepository } from '#services/category_repository'
import { SettingsService } from '#services/settings_service'
import { DEFAULT_SETTINGS } from '#settings/schema'
import type { Transaction } from '#types/firefly'
import type { OutgoingMessage } from '#types/messages'

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    transaction_journal_id: '101',
    group_id: '55',
    type: 'withdrawal',
    date: new Date().toISOString(),
    amount: '12.50',
    description: 'PAIEMENT PAR CARTE X3531 CARREFOUR CITY 12/10',
    source_id: '1',
    source_name: 'Compte Courant Crédit Agricole',
    destination_id: '9',
    destination_name: 'CARREFOUR CITY',
    budget_id: null,
    budget_name: null,
    bill_id: null,
    bill_name: null,
    ...overrides,
  }
}

class FakeFirefly {
  journals = new Map<string, Transaction>()
  listed: Transaction[] = []
  puts: unknown[] = []

  async getJournal(id: string) {
    return this.journals.get(id) ?? null
  }
  async listTransactions() {
    return this.listed
  }
  async updateJournal(
    groupId: string,
    journalId: string,
    fields: { budget_id?: string; category_id?: string }
  ) {
    this.puts.push({ groupId, journalId, ...fields })
    const journal = this.journals.get(journalId)
    if (!journal) return
    this.journals.set(journalId, {
      ...journal,
      ...(fields.budget_id ? { budget_id: fields.budget_id, budget_name: 'Courses' } : {}),
      ...(fields.category_id
        ? { category_id: fields.category_id, category_name: 'Alimentation' }
        : {}),
    })
  }
  async request(method: string, path: string) {
    if (method === 'GET') {
      const splits = [...this.journals.values()].filter((t) => path.endsWith(`/${t.group_id}`))
      return {
        data: {
          id: splits[0]?.group_id,
          type: 'transactions',
          attributes: { transactions: splits },
        },
      }
    }
    this.puts.push({ method, path })
    return undefined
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
}

class FakeCatalog {
  async activeBudgets() {
    return [
      { id: '1', name: 'Courses' },
      { id: '2', name: 'Restauration' },
    ]
  }
  async budget(id: string) {
    return (await this.activeBudgets()).find((b) => b.id === id) ?? null
  }
  async budgetByName(name: string) {
    return (await this.activeBudgets()).find((b) => b.name === name) ?? null
  }
  async categories() {
    return [
      { id: '10', name: 'Alimentation' },
      { id: '11', name: 'Restaurants' },
      { id: '12', name: 'Catégorie libre' },
    ]
  }
  async category(id: string) {
    return (await this.categories()).find((c) => c.id === id) ?? null
  }
  async invalidate() {}
}

const owner = { id: '100000000000000002', mention: '<@100000000000000002>' }

test.group('F1 · classification', () => {
  test('signale un retrait sans budget ou au libellé brut', ({ assert }) => {
    assert.deepEqual(classify(transaction(), 100), {
      kind: 'review',
      reasons: ['no_budget', 'raw_label'],
    })
    assert.deepEqual(
      classify(transaction({ description: 'Carrefour City', budget_id: null }), 100),
      { kind: 'review', reasons: ['no_budget'] }
    )
  })

  test('grosse dépense propre au-delà du seuil, rien en dessous', ({ assert }) => {
    const clean = { description: 'Carrefour City', budget_id: '1', budget_name: 'Courses' }
    assert.deepEqual(classify(transaction({ ...clean, amount: '150.00' }), 100), { kind: 'large' })
    assert.deepEqual(classify(transaction({ ...clean, amount: '-100' }), 100), { kind: 'large' })
    assert.deepEqual(classify(transaction({ ...clean, amount: '99.99' }), 100), { kind: 'clean' })
  })

  test('ignore les types autres que retrait', ({ assert }) => {
    assert.deepEqual(classify(transaction({ type: 'deposit' }), 100), { kind: 'clean' })
  })
})

test.group('F1 · alertes', (group) => {
  let firefly: FakeFirefly
  let notifier: FakeNotifier

  group.each.setup(async () => {
    await SeenJournal.query().delete()
    await AlertMessage.query().delete()
    firefly = new FakeFirefly()
    notifier = new FakeNotifier()
    app.container.swap(FireflyClient, () => firefly as unknown as FireflyClient)
    app.container.swap(Notifier, () => notifier as unknown as Notifier)
    app.container.swap(FireflyCatalog, () => new FakeCatalog() as unknown as FireflyCatalog)
    // Catégories en base : Alimentation rattachée au budget Courses.
    const repository = await app.container.make(CategoryRepository)
    await repository.replaceAll([
      { name: 'Alimentation', budget: 'Courses' },
      { name: 'Restaurants', budget: 'Restauration' },
    ])
    // F1 seul : les dépenses inhabituelles (U3) sont testées dans anomalies.spec.
    const settings = await app.container.make(SettingsService)
    await settings.set('ai', {
      ...DEFAULT_SETTINGS.ai,
      enabled: { ...DEFAULT_SETTINGS.ai.enabled, anomalies: false },
    })
    return async () => {
      await settings.set('ai', DEFAULT_SETTINGS.ai)
      app.container.restoreAll()
    }
  })

  test('poste une alerte une seule fois par journal', async ({ assert }) => {
    firefly.journals.set('101', transaction())
    const alerts = await app.container.make(TransactionAlerts)

    await alerts.analyzeJournal('101')
    await alerts.analyzeJournal('101')

    assert.lengthOf(notifier.sent, 1)
    assert.equal(notifier.sent[0].channel, 'finances')
    const ids = notifier.sent[0]
      .components!.flat()
      .map((c) => ('customId' in c ? c.customId : c.kind))
    assert.includeMembers(ids, ['budget:101', 'rule:101', 'ignore:101'])
    const alert = await AlertMessage.findByOrFail('journal_id', '101')
    assert.equal(alert.status, 'pending')
  })

  test('grosse dépense propre : alerte sans liste ni bouton d’action', async ({ assert }) => {
    firefly.journals.set(
      '102',
      transaction({
        transaction_journal_id: '102',
        description: 'Leclerc',
        budget_id: '1',
        amount: '250',
      })
    )
    const alerts = await app.container.make(TransactionAlerts)
    await alerts.analyzeJournal('102')

    assert.lengthOf(notifier.sent, 1)
    assert.deepEqual(
      notifier.sent[0].components!.flat().map((c) => c.kind),
      ['link']
    )
    assert.isNull(await AlertMessage.findBy('journal_id', '102'))
  })

  test('transaction propre et modeste : rien', async ({ assert }) => {
    firefly.journals.set(
      '103',
      transaction({
        transaction_journal_id: '103',
        description: 'Leclerc',
        budget_id: '1',
        amount: '20',
      })
    )
    const alerts = await app.container.make(TransactionAlerts)
    await alerts.analyzeJournal('103')
    assert.lengthOf(notifier.sent, 0)
    assert.isNotNull(await SeenJournal.find('103'))
  })

  test('envoi Discord raté : le journal sera retenté', async ({ assert }) => {
    firefly.journals.set('104', transaction({ transaction_journal_id: '104' }))
    notifier.fail = true
    const alerts = await app.container.make(TransactionAlerts)

    await assert.rejects(() => alerts.analyzeJournal('104'))
    assert.isNull(await SeenJournal.find('104'))

    notifier.fail = false
    await alerts.analyzeJournal('104')
    assert.lengthOf(notifier.sent, 1)
  })

  test('premier passage : seules les dernières 24 h sont signalées', async ({ assert }) => {
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
    firefly.listed = [
      transaction({ transaction_journal_id: '201', date: old }),
      transaction({ transaction_journal_id: '202' }),
    ]
    const alerts = await app.container.make(TransactionAlerts)

    assert.equal(await alerts.runPass(), 1)
    assert.equal((await SeenJournal.findOrFail('201')).outcome, 'clean')
    assert.equal(await alerts.runPass(), 0)
  })

  test('choix d’un budget : affecté une fois, second clic sans effet', async ({ assert }) => {
    firefly.journals.set('101', transaction())
    const alerts = await app.container.make(TransactionAlerts)
    await alerts.analyzeJournal('101')

    const first = await alerts.assignBudget('101', '1', owner)
    assert.equal(first.type, 'update')
    assert.deepEqual(firefly.puts, [{ groupId: '55', journalId: '101', budget_id: '1' }])
    if (first.type === 'update') {
      assert.include(first.message.embeds[0].description!, 'Budget : Courses')
      assert.isTrue(
        first.message.components!.flat().every((c) => c.kind === 'link' || c.disabled === true)
      )
    }

    const second = await alerts.assignBudget('101', '2', owner)
    assert.equal(second.type, 'reply')
    assert.lengthOf(firefly.puts, 1)
  })

  test('catégorie sur une alerte sans budget : le budget associé est affecté aussi', async ({
    assert,
  }) => {
    firefly.journals.set('101', transaction())
    const alerts = await app.container.make(TransactionAlerts)
    await alerts.analyzeJournal('101')

    // « Alimentation » est rattachée au budget « Courses » (catégories en base)
    const result = await alerts.assignCategory('101', '10', owner)
    assert.deepEqual(firefly.puts, [
      { groupId: '55', journalId: '101', category_id: '10', budget_id: '1' },
    ])
    assert.equal(result.type, 'update')
    assert.equal((await AlertMessage.findByOrFail('journal_id', '101')).status, 'handled')
  })

  test('catégorie sans budget associé : l’alerte reste ouverte', async ({ assert }) => {
    firefly.journals.set('101', transaction())
    const alerts = await app.container.make(TransactionAlerts)
    await alerts.analyzeJournal('101')

    const result = await alerts.assignCategory('101', '12', owner)
    assert.deepEqual(firefly.puts, [{ groupId: '55', journalId: '101', category_id: '12' }])
    assert.equal((await AlertMessage.findByOrFail('journal_id', '101')).status, 'pending')
    if (result.type === 'update') {
      assert.isTrue(
        result.message.components!.flat().some((c) => c.kind === 'select' && !c.disabled)
      )
    }
  })

  test('ignorer : alerte close sans appel à Firefly', async ({ assert }) => {
    firefly.journals.set('101', transaction())
    const alerts = await app.container.make(TransactionAlerts)
    await alerts.analyzeJournal('101')

    const result = await alerts.ignore('101', owner)
    assert.equal(result.type, 'update')
    assert.equal((await AlertMessage.findByOrFail('journal_id', '101')).status, 'ignored')
    assert.lengthOf(firefly.puts, 0)
    assert.equal((await alerts.ignore('101', owner)).type, 'reply')
  })
})
