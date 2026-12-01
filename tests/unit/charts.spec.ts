import { test } from '@japa/runner'
import { renderChart } from '#charts/renderer'
import { budgetsChartConfig, budgetsChartHeight } from '#charts/budgets'
import { budgetPaceChartConfig, cumulativeByDay } from '#charts/budget_pace'
import { expensesDonutConfig, trendChartConfig } from '#charts/report'
import { netWorthChartConfig, netWorthSeries } from '#charts/net_worth'
import { euroTick, shortMonth } from '#charts/theme'
import { renderEmbed, renderPayload } from '#discord/render'
import type { BudgetStatus } from '#services/budget_status'
import { createTranslator } from '#lib/i18n'

/** Messages en français (langue par défaut), comme en production sans réglage. */
const fr = () => createTranslator('fr')

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47])

function status(name: string, spent: number, limit: number): BudgetStatus {
  return { id: name, name, spent, limit, ratio: limit > 0 ? spent / limit : 0 }
}

test.group('Graphiques / calculs', () => {
  test('dépense cumulée jour par jour jusqu’à aujourd’hui', ({ assert }) => {
    const cumulative = cumulativeByDay(
      [
        { date: '2026-11-02T10:00:00+01:00', amount: -20 },
        { date: '2026-11-02T18:00:00+01:00', amount: 5 },
        { date: '2026-11-04', amount: 10 },
        { date: '2026-10-31', amount: 999 },
      ],
      '2026-11',
      '2026-11-05'
    )
    assert.deepEqual(cumulative, [0, 25, 25, 35, 35])
  })

  test('mois passé : cumul jusqu’au dernier jour', ({ assert }) => {
    assert.lengthOf(cumulativeByDay([], '2026-02', '2026-11-05'), 28)
  })

  test('patrimoine net : actifs moins passifs, comptes exclus ignorés', ({ assert }) => {
    const series = netWorthSeries(
      [
        { label: 'Courant', entries: { '2026-10-31T23:59:59+01:00': 1000, '2026-11-30': 1200 } },
        {
          label: 'Livret A',
          entries: { '2026-10-31T23:59:59+01:00': '5000.50', '2026-11-30': 5100 },
        },
        {
          label: 'Prêt étudiant',
          entries: { '2026-10-31T23:59:59+01:00': -3000, '2026-11-30': 2900 },
        },
        { label: 'Compte caché', entries: { '2026-10-31T23:59:59+01:00': 99999 } },
      ],
      new Set(['Prêt étudiant']),
      new Set(['Compte caché'])
    )
    assert.deepEqual(series, [
      { date: '2026-10-31', value: 3000.5 },
      { date: '2026-11-30', value: 3400 },
    ])
  })

  test('budgets : null sans aucune limite, budgets sans limite exclus', ({ assert }) => {
    assert.isNull(budgetsChartConfig([status('Loisirs', 50, 0)], fr()))
    const config = budgetsChartConfig(
      [status('Loisirs', 50, 0), status('Courses', 330, 300)],
      fr()
    )!
    assert.deepEqual(config.data.labels, ['Courses'])
    assert.deepEqual(config.data.datasets[0].data, [110])
  })

  test('donut : au-delà de 7 budgets, regroupement dans « Autres »', ({ assert }) => {
    const budgets = Array.from({ length: 9 }, (_, i) => ({
      name: `B${i}`,
      amount: 100 - i,
      delta: '',
    }))
    const config = expensesDonutConfig(budgets, fr())!
    assert.lengthOf(config.data.labels!, 8)
    assert.include(String(config.data.labels![7]), 'Autres')
    assert.equal(config.data.datasets[0].data[7], 93 + 92)
  })

  test('formats des axes', ({ assert }) => {
    assert.equal(euroTick(1234.6), '1 235 €')
    assert.equal(shortMonth('2026-11'), 'nov. 26')
  })
})

test.group('Graphiques / rendu PNG', () => {
  test('chaque graphique produit un PNG', async ({ assert }) => {
    const configs = [
      budgetsChartConfig([status('Courses', 280, 300), status('Restauration', 130, 100)], fr()),
      budgetPaceChartConfig({
        month: '2026-11',
        limit: 300,
        cumulative: [10, 40, 90, 260],
        tr: fr(),
      }),
      expensesDonutConfig(
        [
          { name: 'Courses', amount: 280, delta: '' },
          { name: 'Voiture', amount: 120, delta: '' },
        ],
        fr()
      ),
      trendChartConfig(
        [
          { month: '2026-10', income: 2100, expenses: 1500, savings: 400 },
          { month: '2026-11', income: 2100, expenses: 1700, savings: 300 },
        ],
        fr()
      ),
      netWorthChartConfig(
        [
          { date: '2026-10-31', value: 10000 },
          { date: '2026-11-30', value: 10400 },
        ],
        fr()
      ),
    ]
    for (const config of configs) {
      const png = await renderChart(config!, { height: budgetsChartHeight([]) })
      assert.isTrue(png.subarray(0, 4).equals(PNG_SIGNATURE))
    }
  }).timeout(20_000)
})

test.group('Graphiques / dans les embeds', () => {
  test('l’image de l’embed référence la pièce jointe', ({ assert }) => {
    assert.deepEqual(renderEmbed({ title: 'Budgets', image: 'budgets.png' }).image, {
      url: 'attachment://budgets.png',
    })
    const payload = renderPayload({
      embeds: [{ image: 'budgets.png' }],
      files: [{ name: 'budgets.png', data: Buffer.from('x') }],
    })
    assert.deepEqual(
      payload.files?.map((f) => f.name),
      ['budgets.png']
    )
  })
})
