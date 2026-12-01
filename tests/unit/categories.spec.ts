import { test } from '@japa/runner'
import { Secret } from '@adonisjs/core/helpers'
import type { Logger } from '@adonisjs/core/logger'
import categoriesConfig from '#config/categories'
import {
  MANAGED_RULE_PREFIX,
  defineCategories,
  desiredRules,
  orderExpenseCategories,
  type CategoriesConfig,
} from '#lib/categories'
import { computePlan } from '#features/category_sync'
import { unclassifiedCounterparts } from '#features/category_suggestions'
import { categorySelects } from '#embeds/transaction_alert'
import { labelsRule } from '#features/rules'
import { computeReport } from '#features/monthly_report'
import { FireflyClient } from '#services/firefly_client'
import type { Transaction } from '#types/firefly'
import { createTranslator } from '#lib/i18n'

/** Messages en français (langue par défaut), comme en production sans réglage. */
const fr = () => createTranslator('fr')

const config: CategoriesConfig = defineCategories({
  ruleGroup: 'Catégories',
  categories: [
    { name: 'Alimentation', budget: 'Courses', fallback: true, merchants: ['Lidl', 'Carrefour'] },
    { name: 'Carburant', budget: 'Voiture', merchants: ['Total'], bills: [] },
    { name: 'Streaming', budget: 'Abonnements', bills: ['Netflix'] },
    { name: 'Salaire', kind: 'income', sources: ['Employeur SA'] },
  ],
})

test.group('Catégories / configuration', () => {
  test('le fichier config/categories.ts est valide', ({ assert }) => {
    assert.isAbove(categoriesConfig.categories.length, 20)
  })

  test('refuse un commerçant rattaché à deux catégories', ({ assert }) => {
    assert.throws(
      () =>
        defineCategories({
          ruleGroup: 'C',
          categories: [
            { name: 'A', merchants: ['Lidl'] },
            { name: 'B', merchants: ['lidl'] },
          ],
        }),
      /commerçant « lidl »/
    )
  })

  test('refuse deux replis pour un même budget', ({ assert }) => {
    assert.throws(
      () =>
        defineCategories({
          ruleGroup: 'C',
          categories: [
            { name: 'A', budget: 'Courses', fallback: true },
            { name: 'B', budget: 'Courses', fallback: true },
          ],
        }),
      /deux replis/
    )
  })
})

test.group('Catégories / règles générées', () => {
  test('abonnements, commerçants, sources, puis replis ; ordre continu', ({ assert }) => {
    const rules = desiredRules(config)
    assert.deepEqual(
      rules.map((r) => r.title),
      [
        `${MANAGED_RULE_PREFIX}Streaming · abonnements`,
        `${MANAGED_RULE_PREFIX}Alimentation · commerçants`,
        `${MANAGED_RULE_PREFIX}Carburant · commerçants`,
        `${MANAGED_RULE_PREFIX}Salaire · sources`,
        `${MANAGED_RULE_PREFIX}Alimentation · repli Courses`,
      ]
    )
    assert.deepEqual(
      rules.map((r) => r.order),
      [1, 2, 3, 4, 5]
    )
  })

  test('commerçants en « l’un ou l’autre », repli sans écraser une catégorie posée', ({
    assert,
  }) => {
    const [, merchants, , , fallback] = desiredRules(config)
    assert.isFalse(merchants.strict)
    assert.deepEqual(
      merchants.triggers.map((t) => [t.type, t.value]),
      [
        ['destination_account_is', 'Lidl'],
        ['destination_account_is', 'Carrefour'],
      ]
    )
    assert.deepEqual(merchants.actions[0], {
      type: 'set_category',
      value: 'Alimentation',
      active: true,
      stop_processing: false,
    })
    assert.isTrue(fallback.strict)
    assert.deepEqual(
      fallback.triggers.map((t) => t.type),
      ['budget_is', 'has_no_category']
    )
  })

  test('plan : création, mise à jour, suppression des seules règles gérées', ({ assert }) => {
    const desired = desiredRules(config)
    const unchanged = { id: '1', type: 'rules', attributes: { ...desired[0], rule_group_id: '9' } }
    const changed = {
      id: '2',
      type: 'rules',
      attributes: { ...desired[1], rule_group_id: '9', triggers: [] },
    }
    const obsolete = {
      id: '3',
      type: 'rules',
      attributes: { ...desired[2], title: `${MANAGED_RULE_PREFIX}Ancienne`, rule_group_id: '9' },
    }
    const plan = computePlan(
      config,
      new Set(['alimentation']),
      true,
      [unchanged, changed, obsolete],
      desired
    )
    assert.deepEqual(plan.createCategories, ['Carburant', 'Streaming', 'Salaire'])
    assert.isFalse(plan.createGroup)
    assert.equal(plan.unchangedRules, 1)
    assert.deepEqual(plan.updateRules, [desired[1].title])
    assert.deepEqual(plan.deleteRules, [`${MANAGED_RULE_PREFIX}Ancienne`])
    assert.lengthOf(plan.createRules, 3)
  })

  test('la règle créée depuis Discord peut poser la catégorie', ({ assert }) => {
    const rule = labelsRule('2', {
      cleanName: 'Total',
      keyword: 'TOTAL',
      categoryName: 'Carburant',
      applyOn: { start: '2026-11-01', end: '2026-11-02' },
    })
    assert.deepInclude(
      rule.actions.map((a) => [a.type, a.value]),
      ['set_category', 'Carburant']
    )
  })
})

test.group('Catégories / Discord', () => {
  test('listes équilibrées sous la limite de 25 options', ({ assert }) => {
    const categories = Array.from({ length: 28 }, (_, i) => ({ id: String(i), name: `C${i}` }))
    assert.deepEqual(
      categorySelects(categories).map((p) => p.length),
      [14, 14]
    )
    assert.deepEqual(
      categorySelects(categories.slice(0, 10)).map((p) => p.length),
      [10]
    )
  })

  test('tri des catégories de dépense comme la configuration, revenus exclus', ({ assert }) => {
    const ordered = orderExpenseCategories(
      [
        { id: '1', name: 'Salaire' },
        { id: '2', name: 'Streaming' },
        { id: '3', name: 'Zzz libre' },
        { id: '4', name: 'Alimentation' },
      ],
      config
    )
    assert.deepEqual(
      ordered.map((c) => c.name),
      ['Alimentation', 'Streaming', 'Zzz libre']
    )
  })
})

test.group('Catégories / suggestions', () => {
  function tx(destination: string, amount: string, budget: string | null): Transaction {
    return {
      transaction_journal_id: '1',
      group_id: '1',
      type: 'withdrawal',
      date: '2026-11-02',
      amount,
      description: destination,
      source_id: '1',
      source_name: 'Courant',
      destination_id: '2',
      destination_name: destination,
      budget_id: budget ? '1' : null,
      budget_name: budget,
      bill_id: null,
      bill_name: null,
    }
  }

  test('commerçants non classés, triés par montant, catégorie suggérée', ({ assert }) => {
    const usage = unclassifiedCounterparts(
      [
        tx('Lidl', '20', 'Courses'),
        tx('Auchan', '30', 'Courses'),
        tx('Auchan', '15', 'Courses'),
        tx('Cinéma', '12', null),
        tx('(unknown destination)', '99', null),
        // déjà catégorisée (ex. repli de budget) : ignorée
        {
          ...tx('Cash account', '50', 'Restauration'),
          category_id: '7',
          category_name: 'Restaurants',
        },
      ],
      'destination',
      config
    )
    assert.deepEqual(
      usage.map((u) => [u.name, u.count, u.total, u.suggestion]),
      [
        ['Auchan', 2, 45, 'Alimentation'],
        ['Cinéma', 1, 12, null],
      ]
    )
  })
})

test.group('Catégories / rapport', () => {
  test('répartition par catégorie avec « sans catégorie » et évolution', ({ assert }) => {
    const report = computeReport(
      {
        month: '2026-11',
        income: [],
        expenses: [],
        previousExpenses: [],
        budgets: [],
        noBudget: [],
        previousBudgets: [],
        expenseAccounts: [],
        savings: 0,
        categories: [
          { name: 'Alimentation', amount: 200 },
          { name: 'Carburant', amount: 90 },
        ],
        noCategory: [{ name: '', amount: 40 }],
        previousCategories: [{ name: 'Alimentation', amount: 160 }],
      },
      fr()
    )
    assert.deepEqual(report.categories, [
      { name: 'Alimentation', amount: 200, delta: ' (+25 %)' },
      { name: 'Carburant', amount: 90, delta: '' },
      { name: '(sans catégorie)', amount: 40, delta: '' },
    ])
  })
})

test.group('Catégories / client Firefly', (group) => {
  const original = globalThis.fetch
  group.each.teardown(() => {
    globalThis.fetch = original
  })

  test('modifier un journal renvoie tous les splits du groupe', async ({ assert }) => {
    const bodies: unknown[] = []
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      if (init.method === 'GET') {
        return Response.json({
          data: {
            id: '55',
            type: 'transactions',
            attributes: {
              transactions: [{ transaction_journal_id: 101 }, { transaction_journal_id: 102 }],
            },
          },
        })
      }
      bodies.push(JSON.parse(String(init.body)))
      return new Response(null, { status: 204 })
    }) as typeof fetch

    const client = new FireflyClient({
      baseUrl: 'http://firefly.test',
      token: new Secret('t'),
      logger: { warn() {} } as unknown as Logger,
    })
    await client.updateJournal('55', '101', { category_id: '10' })
    assert.deepEqual((bodies[0] as { transactions: unknown[] }).transactions, [
      { transaction_journal_id: '101', category_id: '10' },
      { transaction_journal_id: '102' },
    ])
  })
})
