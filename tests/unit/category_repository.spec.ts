import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { CategoryError, CategoryRepository } from '#services/category_repository'
import { categoriesFromRules } from '#services/category_bootstrap'
import { MANAGED_RULE_PREFIX } from '#lib/categories'
import type { Rule } from '#types/firefly'

test.group('Catégories en base', (group) => {
  let repository: CategoryRepository

  group.each.setup(async () => {
    repository = await app.container.make(CategoryRepository)
    await repository.replaceAll([
      { name: 'Alimentation', budget: 'Courses', fallback: true, merchants: ['Lidl'] },
      { name: 'Maison & entretien', budget: 'Courses', merchants: [] },
      { name: 'Salaire', kind: 'income', sources: ['Employeur'] },
    ])
  })

  test('relecture fidèle, dans l’ordre', async ({ assert }) => {
    const config = await repository.load()
    assert.deepEqual(
      config.categories.map((c) => [c.name, c.budget, c.fallback, c.merchants]),
      [
        ['Alimentation', 'Courses', true, ['Lidl']],
        ['Maison & entretien', 'Courses', false, []],
        ['Salaire', undefined, false, []],
      ]
    )
    assert.equal(config.categories[2].kind, 'income')
  })

  test('rattacher un commerçant le retire de son ancienne catégorie', async ({ assert }) => {
    const previous = await repository.attach('Maison & entretien', 'merchant', 'lidl')
    assert.equal(previous, 'Alimentation')
    const config = await repository.load()
    assert.deepEqual(config.categories[0].merchants, [])
    assert.deepEqual(config.categories[1].merchants, ['lidl'])
  })

  test('une seule catégorie par défaut par budget', async ({ assert }) => {
    await repository.setFallback('Maison & entretien', true)
    const config = await repository.load()
    assert.deepEqual(
      config.categories.map((c) => c.fallback),
      [false, true, false]
    )
  })

  test('erreurs métier lisibles', async ({ assert }) => {
    await assert.rejects(() => repository.add({ name: 'alimentation' }), CategoryError)
    await assert.rejects(() => repository.detach('merchant', 'Inconnu'), CategoryError)
    await assert.rejects(() => repository.setFallback('Salaire', true), CategoryError)
    await assert.rejects(() => repository.remove('Nope'), CategoryError)
  })

  test('supprimer une catégorie supprime ses correspondances', async ({ assert }) => {
    await repository.remove('Alimentation')
    const config = await repository.load()
    assert.notInclude(
      config.categories.map((c) => c.name),
      'Alimentation'
    )
  })
})

test.group('Catégories / reprise depuis Firefly', () => {
  function rule(title: string, triggers: [string, string][], category: string): Rule {
    return {
      title: `${MANAGED_RULE_PREFIX}${title}`,
      rule_group_id: '9',
      trigger: 'store-journal',
      active: true,
      strict: false,
      stop_processing: true,
      triggers: triggers.map(([type, value]) => ({ type, value })),
      actions: [{ type: 'set_category', value: category }],
    }
  }

  test('reconstruit catégories, correspondances et repli', ({ assert }) => {
    const categories = categoriesFromRules([
      rule('Streaming · abonnements', [['bill_is', 'Netflix']], 'Streaming'),
      rule('Alimentation · commerçants', [['destination_account_is', 'Lidl']], 'Alimentation'),
      rule(
        'Alimentation · repli Courses',
        [
          ['budget_is', 'Courses'],
          ['has_no_category', 'true'],
        ],
        'Alimentation'
      ),
      rule('Salaire · sources', [['source_account_is', 'Employeur']], 'Salaire'),
      { ...rule('x', [], 'Ignorée'), title: 'Règle écrite à la main' },
    ])
    assert.deepEqual(
      categories.map((c) => [
        c.name,
        c.kind,
        c.budget,
        c.fallback,
        c.merchants,
        c.bills,
        c.sources,
      ]),
      [
        ['Streaming', 'expense', undefined, undefined, [], ['Netflix'], []],
        ['Alimentation', 'expense', 'Courses', true, ['Lidl'], [], []],
        ['Salaire', 'income', undefined, undefined, [], [], ['Employeur']],
      ]
    )
  })
})
