import { test } from '@japa/runner'
import { formatEuro, formatMonth, formatPercent } from '#lib/format'
import { addDays, daysBetween, isValidMonth, monthPeriod, previousMonth } from '#lib/period'

test.group('formatEuro', () => {
  test('formate un montant à la française', ({ assert }) => {
    assert.equal(formatEuro(1234.56), '1 234,56 €')
    assert.equal(formatEuro(0), '0,00 €')
    assert.equal(formatEuro(1234567.8), '1 234 567,80 €')
  })

  test('accepte une chaîne et les montants négatifs', ({ assert }) => {
    assert.equal(formatEuro('-42.5'), '-42,50 €')
    assert.equal(formatEuro(-1234.56), '-1 234,56 €')
  })

  test('valeur invalide → 0,00 €', ({ assert }) => {
    assert.equal(formatEuro('abc'), '0,00 €')
  })

  test('pourcentage et mois', ({ assert }) => {
    assert.equal(formatPercent(0.452), '45,2 %')
    assert.equal(formatMonth('2026-10'), 'octobre 2026')
  })
})

test.group('périodes', () => {
  test('monthPeriod gère les fins de mois et les années bissextiles', ({ assert }) => {
    assert.deepEqual(monthPeriod('2026-10'), { start: '2026-10-01', end: '2026-10-31' })
    assert.deepEqual(monthPeriod('2028-02'), { start: '2028-02-01', end: '2028-02-29' })
    assert.deepEqual(monthPeriod('2026-02'), { start: '2026-02-01', end: '2026-02-28' })
  })

  test('previousMonth passe l’année', ({ assert }) => {
    assert.equal(previousMonth('2026-01'), '2025-12')
    assert.equal(previousMonth('2026-10'), '2026-09')
  })

  test('daysBetween et addDays', ({ assert }) => {
    assert.equal(daysBetween('2027-02-15', '2027-02-25'), 10)
    assert.equal(daysBetween('2027-02-26', '2027-02-25'), -1)
    assert.equal(daysBetween('2026-03-28', '2026-03-30'), 2)
    assert.equal(addDays('2026-12-30', 3), '2027-01-02')
  })

  test('isValidMonth', ({ assert }) => {
    assert.isTrue(isValidMonth('2026-10'))
    assert.isFalse(isValidMonth('2026-13'))
    assert.isFalse(isValidMonth('2026-1'))
  })
})
