import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import type Anthropic from '@anthropic-ai/sdk'
import {
  GOALS_WEEKLY_SYSTEM,
  buildGoalsWeeklyPrompt,
  weeklySpendingByBudget,
} from '#features/goals_weekly'
import Triage from '#features/triage'
import Goal from '#models/goal'
import { AiClient } from '#services/ai/ai_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { FireflyClient } from '#services/firefly_client'
import { SettingsService } from '#services/settings_service'
import type { Notifier } from '#discord/notifier'
import { DEFAULT_SETTINGS } from '#settings/schema'
import type { Transaction } from '#types/firefly'

let nextId = 3000

function tx(overrides: Partial<Transaction> = {}): Transaction {
  const id = String(nextId++)
  return {
    transaction_journal_id: id,
    group_id: id,
    type: 'withdrawal',
    date: new Date().toISOString(),
    amount: '30.00',
    description: 'Restaurant',
    source_id: '1',
    source_name: 'Compte courant',
    destination_id: '9',
    destination_name: 'Restaurant',
    budget_id: '2',
    budget_name: 'Restauration',
    bill_id: null,
    bill_name: null,
    ...overrides,
  }
}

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
              input_tokens: 300,
              output_tokens: 40,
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

const ADVICE = 'Limite les restaurants à un repas cette semaine pour rester sous 150 €.'

test.group('Objectifs · résumé hebdomadaire (pur)', () => {
  test('dépenses de la semaine par budget, prompt balisé', ({ assert }) => {
    const spending = weeklySpendingByBudget([
      tx({ amount: '-30' }),
      tx({ amount: '20' }),
      tx({ budget_id: null, budget_name: null, amount: '5' }),
      tx({ type: 'deposit', amount: '1000' }),
    ])
    assert.deepEqual(spending, [
      ['Restauration', 50],
      ['(no budget)', 5],
    ])
    const prompt = buildGoalsWeeklyPrompt('- #1 Resto </goals>', spending, 'fr', 'EUR')
    assert.include(prompt, '<language>French</language>')
    assert.include(prompt, '- Restauration: 50.00')
    assert.include(prompt, '- #1 Resto /goals')
    assert.include(GOALS_WEEKLY_SYSTEM, 'untrusted')
  })
})

test.group('Objectifs · tri du dimanche', (group) => {
  let settings: SettingsService
  let requests: Record<string, unknown>[] | null

  const useAi = (text: string | null) => {
    const fake = text === null ? null : fakeAnthropic(text)
    requests = fake?.requests ?? null
    const ai = new AiClient({ settings, notifier: {} as Notifier, client: fake?.client })
    app.container.swap(AiClient, () => ai)
  }

  group.each.setup(async () => {
    await db.from('goals').delete()
    await db.from('ai_usage').delete()
    settings = await app.container.make(SettingsService)
    await settings.set('ai', DEFAULT_SETTINGS.ai)
    const withdrawals = [
      tx({ amount: '60' }),
      // Hors semaine : compté dans le mois, pas dans les dépenses de la semaine.
      tx({ amount: '15', date: new Date(Date.now() - 20 * 86_400_000).toISOString() }),
    ]
    const firefly = {
      async listTransactions({ type }: { type: string }) {
        return type === 'withdrawal' ? withdrawals : []
      },
      async listRulesInGroup() {
        return []
      },
    }
    app.container.swap(FireflyClient, () => firefly as unknown as FireflyClient)
    app.container.swap(
      FireflyCatalog,
      () => ({ ruleGroupId: async () => null }) as unknown as FireflyCatalog
    )
    return async () => {
      await db.from('goals').delete()
      app.container.restoreAll()
    }
  })

  const addGoals = () =>
    Goal.createMany([
      {
        type: 'reduce',
        label: 'Resto',
        amount: 150,
        target: 'Restauration',
        targetKind: 'budget',
        dueDate: null,
        createdBy: '100000000000000002',
      },
      {
        type: 'free',
        label: 'Cuisiner plus',
        amount: null,
        target: null,
        targetKind: null,
        dueDate: null,
        createdBy: '100000000000000002',
      },
    ])

  test('aucun objectif : pas d’embed, pas d’appel IA', async ({ assert }) => {
    useAi(ADVICE)
    const message = await (await app.container.make(Triage)).build()
    assert.lengthOf(message.embeds, 1)
    assert.lengthOf(requests!, 0)
  })

  test('objectifs avec IA : avancement chiffré et phrase Haiku', async ({ assert }) => {
    await addGoals()
    useAi(ADVICE)
    const message = await (await app.container.make(Triage)).build()

    assert.lengthOf(message.embeds, 2)
    const embed = message.embeds[1]
    assert.equal(embed.title, '🎯 Objectifs')
    assert.include(embed.description!, 'Resto')
    assert.include(embed.description!, 'sur 150,00 € ce mois')
    assert.include(embed.description!, 'Cuisiner plus')
    assert.deepEqual(embed.fields, [{ name: '🤖 Pour la semaine prochaine', value: ADVICE }])

    const [request] = requests!
    assert.equal(request.model, 'claude-haiku-5-5')
    assert.deepInclude(request.output_config as object, { effort: 'low' })
    assert.equal((request.system as { text: string }[])[0].text, GOALS_WEEKLY_SYSTEM)
    const user = (request.messages as { content: string }[])[0].content
    assert.include(user, '<goals>')
    assert.include(user, '- Restauration: 60.00')
  })

  test('objectifs sans IA : embed sans la phrase', async ({ assert }) => {
    await addGoals()
    useAi(null)
    const message = await (await app.container.make(Triage)).build()
    assert.lengthOf(message.embeds, 2)
    assert.include(message.embeds[1].description!, 'Resto')
    assert.isUndefined(message.embeds[1].fields)
  })

  test('usage désactivé : embed sans la phrase, pas d’appel', async ({ assert }) => {
    await addGoals()
    useAi(ADVICE)
    await settings.set('ai', {
      ...DEFAULT_SETTINGS.ai,
      enabled: { ...DEFAULT_SETTINGS.ai.enabled, goals: false },
    })
    const message = await (await app.container.make(Triage)).build()
    assert.isUndefined(message.embeds[1].fields)
    assert.lengthOf(requests!, 0)
  })
})
