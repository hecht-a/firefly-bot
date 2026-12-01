import { test } from '@japa/runner'
import {
  computeReport,
  computeSavings,
  delta,
  pyRound,
  toInsightRows,
  type ReportInput,
} from '#features/monthly_report'
import type { Transaction } from '#types/firefly'
import { createTranslator } from '#lib/i18n'

/** Messages en français (langue par défaut), comme en production sans réglage. */
const fr = () => createTranslator('fr')

function transfer(partial: Partial<Transaction>): Transaction {
  return {
    transaction_journal_id: '1',
    group_id: '1',
    type: 'transfer',
    date: '2026-10-05T00:00:00+02:00',
    amount: '0',
    description: 'Virement',
    source_id: null,
    source_name: null,
    destination_id: null,
    destination_name: null,
    budget_id: null,
    budget_name: null,
    bill_id: null,
    bill_name: null,
    ...partial,
  }
}

const baseInput: ReportInput = {
  month: '2026-10',
  income: [{ name: 'Salaire', amount: 2500 }],
  expenses: [{ name: 'EUR', amount: 1500 }],
  previousExpenses: [{ name: 'EUR', amount: 1200 }],
  budgets: [
    { name: 'Courses', amount: 400 },
    { name: 'Restauration', amount: 150 },
  ],
  noBudget: [{ name: 'EUR', amount: 80 }],
  previousBudgets: [
    { name: 'Courses', amount: 400 },
    { name: 'Restauration', amount: 100 },
  ],
  expenseAccounts: [
    { name: 'A', amount: 10 },
    { name: 'B', amount: 60 },
    { name: 'C', amount: 30 },
    { name: 'D', amount: 50 },
    { name: 'E', amount: 20 },
    { name: 'F', amount: 40 },
  ],
  savings: 600,
}

test.group('rapport mensuel : calculs', () => {
  test('pyRound arrondit au pair comme Python 3', ({ assert }) => {
    assert.equal(pyRound(2.5), 2)
    assert.equal(pyRound(3.5), 4)
    assert.equal(pyRound(-2.5), -2)
    assert.equal(pyRound(2.6), 3)
    assert.equal(pyRound(24.4), 24)
  })

  test('delta : vide sans précédent, (=) à 0, signe sinon', ({ assert }) => {
    assert.equal(delta(100, undefined, fr()), '')
    assert.equal(delta(100, 0, fr()), '')
    assert.equal(delta(100, 100, fr()), ' (=)')
    assert.equal(delta(1500, 1200, fr()), ' (+25 %)')
    assert.equal(delta(150, 200, fr()), ' (-25 %)')
    assert.equal(delta(100.4, 100, fr()), ' (=)')
  })

  test('toInsightRows : montants positifs et nom par défaut', ({ assert }) => {
    const rows = toInsightRows(
      [
        { name: 'Courses', difference: '-12.3', difference_float: -12.3 },
        { difference: '-1', difference_float: -1 },
      ],
      fr()
    )
    assert.deepEqual(rows, [
      { name: 'Courses', amount: 12.3 },
      { name: '(sans nom)', amount: 1 },
    ])
  })

  test('totaux, solde, taux d’épargne et budgets', ({ assert }) => {
    const report = computeReport(baseInput, fr())
    assert.equal(report.income, 2500)
    assert.equal(report.expenses, 1500)
    assert.equal(report.expensesDelta, ' (+25 %)')
    assert.equal(report.balance, 1000)
    assert.equal(report.savingsRate, 24)
    assert.deepEqual(report.budgets, [
      { name: 'Courses', amount: 400, delta: ' (=)' },
      { name: 'Restauration', amount: 150, delta: ' (+50 %)' },
      { name: '(sans budget)', amount: 80, delta: '' },
    ])
    assert.deepEqual(
      report.topExpenses.map((r) => r.name),
      ['B', 'D', 'F', 'C', 'E']
    )
  })

  test('sans revenu : pas de taux d’épargne', ({ assert }) => {
    const report = computeReport({ ...baseInput, income: [], noBudget: [] }, fr())
    assert.isNull(report.savingsRate)
    assert.notInclude(
      report.budgets.map((b) => b.name),
      '(sans budget)'
    )
  })

  test('épargne nette hors transferts entre comptes d’épargne', ({ assert }) => {
    const names = ['Livret A', 'PEA']
    const accounts = [
      { id: '10', name: 'Livret A' },
      { id: '11', name: 'PEA' },
      { id: '1', name: 'Compte Courant' },
    ]
    const transfers = new Map<string, Transaction[]>([
      [
        '10',
        [
          // Courant → Livret A : +300
          transfer({
            amount: '300',
            source_id: '1',
            source_name: 'Compte Courant',
            destination_id: '10',
            destination_name: 'Livret A',
          }),
          // Livret A → Courant : -50
          transfer({
            amount: '50',
            source_id: '10',
            source_name: 'Livret A',
            destination_id: '1',
            destination_name: 'Compte Courant',
          }),
          // Livret A → PEA : neutre
          transfer({
            amount: '1000',
            source_id: '10',
            source_name: 'Livret A',
            destination_id: '11',
            destination_name: 'PEA',
          }),
        ],
      ],
      [
        '11',
        [
          transfer({
            amount: '1000',
            source_id: '10',
            source_name: 'Livret A',
            destination_id: '11',
            destination_name: 'PEA',
          }),
          // Courant → PEA : +200
          transfer({
            amount: '200',
            source_id: '1',
            source_name: 'Compte Courant',
            destination_id: '11',
            destination_name: 'PEA',
          }),
        ],
      ],
    ])
    assert.equal(computeSavings(names, accounts, transfers), 450)
  })

  test('compte d’épargne absent de Firefly : ignoré', ({ assert }) => {
    assert.equal(computeSavings(['PER'], [{ id: '1', name: 'Compte Courant' }], new Map()), 0)
  })
})
