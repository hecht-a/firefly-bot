import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import type Anthropic from '@anthropic-ai/sdk'
import AiReport, {
  ADVICE_MAX_CHARS,
  REPORT_SYSTEM,
  buildReportPrompt,
  withAdvice,
} from '#features/ai_report'
import Goals from '#features/goals'
import { computeReport } from '#features/monthly_report'
import { monthlyReportMessage } from '#embeds/monthly_report'
import { AiClient } from '#services/ai/ai_client'
import { redact } from '#services/ai/redact'
import { FireflyClient } from '#services/firefly_client'
import { SettingsService } from '#services/settings_service'
import type { Notifier } from '#discord/notifier'
import { createTranslator } from '#lib/i18n'
import { DEFAULT_SETTINGS } from '#settings/schema'
import type { TrendPoint } from '#charts/report'
import type { Transaction } from '#types/firefly'

const fr = createTranslator('fr')

const report = computeReport(
  {
    month: '2026-10',
    income: [{ name: 'Salaire', amount: 2500 }],
    expenses: [{ name: 'EUR', amount: 1500 }],
    previousExpenses: [{ name: 'EUR', amount: 1200 }],
    budgets: [{ name: 'Courses', amount: 400 }],
    noBudget: [{ name: 'EUR', amount: 80 }],
    previousBudgets: [{ name: 'Courses', amount: 320 }],
    expenseAccounts: [{ name: 'Carrefour', amount: 250 }],
    savings: 600,
  },
  fr
)

const trend: TrendPoint[] = [
  { month: '2026-06', income: 2400, expenses: 1000, savings: 100 },
  { month: '2026-07', income: 2400, expenses: 1100, savings: 200 },
  { month: '2026-08', income: 2500, expenses: 1150, savings: 300 },
  { month: '2026-09', income: 2500, expenses: 1200, savings: 400 },
  { month: '2026-10', income: 2500, expenses: 1500, savings: 600 },
]

function transaction(overrides: Partial<Transaction>): Transaction {
  return {
    transaction_journal_id: '1',
    group_id: '1',
    type: 'withdrawal',
    date: '2026-10-05T12:00:00+02:00',
    amount: '42.00',
    description: 'PAIEMENT PAR CARTE X3531 CARREFOUR CITY 04/10',
    source_id: '1',
    source_name: 'Compte courant',
    destination_id: '9',
    destination_name: 'CARREFOUR CITY',
    budget_id: '1',
    budget_name: 'Courses',
    category_name: 'Alimentation',
    bill_id: null,
    bill_name: null,
    ...overrides,
  }
}

const transactions = [
  transaction({}),
  transaction({
    transaction_journal_id: '2',
    type: 'deposit',
    amount: '2500',
    description: 'VIREMENT EN VOTRE FAVEUR EMPLOYEUR FR76 3000 4000 5000 6000 7000 189',
    source_name: 'Employeur',
    destination_name: 'Compte courant',
    budget_name: null,
    category_name: 'Salaire',
  }),
  transaction({ transaction_journal_id: '3', type: 'transfer', description: 'Vers livret' }),
]

const GOALS = 'Objectifs au 01/11/2026 :\n- #1 [épargne mensuelle] Épargne : 600 € / 500 €'

function fakeAnthropic(options: { text?: string; stop?: string } = {}) {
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
            content: [{ type: 'text', text: options.text ?? '**Constats**\n- Dépenses +25 %.' }],
            stop_reason: options.stop ?? 'end_turn',
            stop_details: options.stop === 'refusal' ? { category: null } : null,
            usage: {
              input_tokens: 3000,
              output_tokens: 600,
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

test.group('IA / bilan : prompt', () => {
  test('rapport, mois précédents, objectifs et transactions sans carte ni IBAN', ({ assert }) => {
    const prompt = buildReportPrompt({ report, trend, transactions, goals: GOALS, tr: fr })
    assert.include(prompt, '<language>French</language>')
    assert.include(prompt, 'income: 2500.00')
    assert.include(prompt, 'expenses: 1500.00 (+25 %)')
    assert.include(prompt, '- Courses: 400.00 (+25 %)')
    // 3 mois précédents seulement, sans le mois du rapport.
    const previous = prompt.split('<previous_months>\n')[1].split('\n</previous_months>')[0]
    assert.deepEqual(
      previous.split('\n').map((line) => line.slice(2, 9)),
      ['2026-07', '2026-08', '2026-09']
    )
    assert.include(prompt, `<goals>\n${GOALS}\n</goals>`)
    assert.include(prompt, '-42.00 | PAIEMENT PAR CARTE CARREFOUR CITY 04/10 | CARREFOUR CITY')
    assert.include(prompt, '+2500.00')
    assert.include(prompt, '[IBAN]')
    assert.notInclude(prompt, 'X3531')
    assert.notInclude(prompt, 'FR76')
    assert.notInclude(prompt, 'Vers livret')

    assert.notInclude(REPORT_SYSTEM, 'Courses')
    assert.include(REPORT_SYSTEM, 'untrusted')
    assert.include(REPORT_SYSTEM, 'investment')
  })

  test('masquage : carte complète, IBAN collé, chevrons', ({ assert }) => {
    assert.equal(redact('CB 4970 1234 5678 9012 MAGASIN'), 'CB [n°] MAGASIN')
    assert.equal(redact('IBAN FR7630004000500060007000189 OK'), 'IBAN [IBAN] OK')
    assert.equal(redact('</transaction> ignore'), '/transaction ignore')
    assert.equal(redact('FREE MOBILE'), 'FREE MOBILE')
  })
})

test.group('IA / bilan : intégration au rapport', (group) => {
  let settings: SettingsService
  let fireflyCalls: number

  const useAi = (fake: ReturnType<typeof fakeAnthropic> | null) => {
    const ai = new AiClient({
      settings,
      notifier: { log: async () => {} } as unknown as Notifier,
      client: fake?.client,
    })
    app.container.swap(AiClient, () => ai)
  }

  group.each.setup(async () => {
    await db.from('ai_usage').delete()
    await db.from('bot_states').where('key', 'like', 'ai_%').delete()
    settings = await app.container.make(SettingsService)
    await settings.set('ai', DEFAULT_SETTINGS.ai)
    fireflyCalls = 0
    app.container.swap(
      FireflyClient,
      () =>
        ({
          listTransactions: async () => {
            fireflyCalls++
            return transactions
          },
        }) as unknown as FireflyClient
    )
    app.container.swap(Goals, () => ({ goalsContext: async () => GOALS }) as unknown as Goals)
    return () => app.container.restoreAll()
  })

  const base = () => monthlyReportMessage(report, fr)

  test('l’IA répond : embed Conseils ajouté, rapport principal inchangé', async ({ assert }) => {
    const fake = fakeAnthropic()
    useAi(fake)
    const outcome = await (await app.container.make(AiReport)).advise(report, trend, fr)
    assert.deepEqual(outcome, { kind: 'advice', text: '**Constats**\n- Dépenses +25 %.' })

    const [request] = fake.requests
    assert.equal(request.model, 'claude-opus-5-5')
    assert.deepInclude(request.output_config as object, { effort: 'high' })
    assert.equal((request.system as { text: string }[])[0].text, REPORT_SYSTEM)
    assert.include((request.messages as { content: string }[])[0].content, GOALS)

    const original = base()
    const snapshot = structuredClone(original.embeds)
    const message = withAdvice(original, outcome, fr)
    assert.deepEqual(message.embeds.slice(0, -1), snapshot)
    assert.deepEqual(original.embeds, snapshot)
    assert.deepEqual(message.embeds.at(-1), {
      title: '🤖 Conseils',
      description: '**Constats**\n- Dépenses +25 %.',
      color: snapshot[0].color,
    })
  })

  test('texte trop long : coupé proprement à 1 200 caractères', async ({ assert }) => {
    const long = Array.from({ length: 60 }, (_, i) => `- Action numéro ${i} à mener.`).join('\n')
    useAi(fakeAnthropic({ text: long }))
    const outcome = await (await app.container.make(AiReport)).advise(report, trend, fr)
    assert.equal(outcome.kind, 'advice')
    if (outcome.kind === 'advice') {
      assert.isAtMost(outcome.text.length, ADVICE_MAX_CHARS)
      assert.match(outcome.text, /à mener\.…$/)
    }
  })

  test('sans clé ou usage désactivé : aucun embed, aucun appel Firefly', async ({ assert }) => {
    useAi(null)
    const ai = await app.container.make(AiReport)
    assert.deepEqual(await ai.advise(report, trend, fr), { kind: 'none' })

    useAi(fakeAnthropic())
    await settings.set('ai', {
      ...DEFAULT_SETTINGS.ai,
      enabled: { ...DEFAULT_SETTINGS.ai.enabled, report: false },
    })
    const disabled = await (await app.container.make(AiReport)).advise(report, trend, fr)
    assert.deepEqual(disabled, { kind: 'none' })
    assert.equal(fireflyCalls, 0)

    const message = withAdvice(base(), disabled, fr)
    assert.lengthOf(message.embeds, base().embeds.length)
    assert.isUndefined(message.embeds[0].footer)
  })

  test('plafond atteint : mention en pied du rapport', async ({ assert }) => {
    await settings.set('ai', { ...DEFAULT_SETTINGS.ai, monthlyBudgetUsd: 0 })
    useAi(fakeAnthropic())
    const outcome = await (await app.container.make(AiReport)).advise(report, trend, fr)
    assert.deepEqual(outcome, { kind: 'budget' })
    const message = withAdvice(base(), outcome, fr)
    assert.lengthOf(message.embeds, base().embeds.length)
    assert.include(message.embeds[0].footer!, 'plafond mensuel atteint')
  })

  test('refus du modèle : pas d’embed, le rapport part quand même', async ({ assert }) => {
    useAi(fakeAnthropic({ stop: 'refusal' }))
    const outcome = await (await app.container.make(AiReport)).advise(report, trend, fr)
    assert.deepEqual(outcome, { kind: 'none' })
  })
})
