import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { isValidCron } from '#settings/schema'
import { defineCategories } from '#lib/categories'
import { CategoryError, CategoryRepository } from '#services/category_repository'
import { CategoryBootstrap } from '#services/category_bootstrap'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import CategorySync from '#features/category_sync'
import BotState from '#models/bot_state'
import botConfig from '#config/bot'
import { commands } from '#discord/interactions/config'

const owner = { id: '100000000000000002', mention: '<@100000000000000002>' }

test.group('Revue phase 1 / horaires', () => {
  test('rejette les expressions cron que le planificateur refuserait', ({ assert }) => {
    for (const bad of ['99 * * * *', '0 25 * * *', '*/0 * * * *', '0 9 31 2 *', '1-0 * * * *']) {
      assert.isFalse(isValidCron(bad), bad)
    }
    for (const good of ['7 * * * *', '12 10 * * 0', '40 8 1 * *', '*/15 8-20 * * 1-5']) {
      assert.isTrue(isValidCron(good), good)
    }
  })
})

test.group('Revue phase 1 / catégories', (group) => {
  let repository: CategoryRepository

  group.each.setup(async () => {
    repository = await app.container.make(CategoryRepository)
    await repository.replaceAll([
      { name: 'Alimentation', budget: 'Courses', fallback: true },
      { name: 'Restaurants', budget: 'Restauration', fallback: true },
    ])
    await db.from('bot_states').where('key', 'categories_bootstrapped').delete()
    return () => app.container.restoreAll()
  })

  test('noms en double refusés quelle que soit la casse', ({ assert }) => {
    assert.throws(() =>
      defineCategories({ ruleGroup: 'C', categories: [{ name: 'Courses' }, { name: 'courses' }] })
    )
  })

  test('changer de budget retire le statut de catégorie par défaut', async ({ assert }) => {
    await repository.setBudget('Alimentation', 'Restauration')
    const config = await repository.load()
    assert.deepEqual(
      config.categories.map((c) => [c.name, c.budget, c.fallback]),
      [
        ['Alimentation', 'Restauration', false],
        ['Restaurants', 'Restauration', true],
      ]
    )
  })

  test('initialisation : marqueur posé, pas de reprise après suppression', async ({ assert }) => {
    const bootstrap = await app.container.make(CategoryBootstrap)
    assert.equal(await bootstrap.run(), 'existing')
    assert.isNotNull(await BotState.read('categories_bootstrapped'))

    await repository.replaceAll([])
    assert.equal(await bootstrap.run(), 'existing')
    assert.isTrue(await repository.isEmpty())
  })

  test('initialisation : Firefly en erreur → nouvel essai, pas de liste générique', async ({
    assert,
  }) => {
    await repository.replaceAll([])
    app.container.swap(
      FireflyClient,
      () =>
        ({
          listRuleGroups: async () => {
            throw new Error('Firefly coupé')
          },
        }) as unknown as FireflyClient
    )
    const bootstrap = await app.container.make(CategoryBootstrap)
    // L'ancien fichier config/categories.ts est encore présent : on le neutralise.
    ;(bootstrap as unknown as { legacyFile: () => Promise<[]> }).legacyFile = async () => []

    assert.equal(await bootstrap.run(), 'retry')
    assert.isTrue(await repository.isEmpty())
    assert.isNull(await BotState.read('categories_bootstrapped'))
  })

  test('synchro refusée si elle supprimerait toutes les règles gérées', async ({ assert }) => {
    await repository.replaceAll([])
    app.container.swap(
      FireflyClient,
      () =>
        ({
          listCategories: async () => [],
          listRuleGroups: async () => [
            { id: '9', type: 'rule_groups', attributes: { title: 'Catégories', active: true } },
          ],
          listRulesInGroup: async () => [
            {
              id: '1',
              type: 'rules',
              attributes: { title: 'Catégorie · Alimentation · commerçants' },
            },
          ],
        }) as unknown as FireflyClient
    )
    app.container.swap(
      FireflyCatalog,
      () => ({ invalidate: async () => {} }) as unknown as FireflyCatalog
    )
    const sync = await app.container.make(CategorySync)
    await assert.rejects(() => sync.run({ dryRun: true }), CategoryError)
  })
})

test.group('Revue phase 1 / droits', () => {
  test('/config role refuse @everyone', async ({ assert }) => {
    const config = commands.find((c) => c.name === 'config')!
    const result = await config.handle({
      user: owner,
      subcommand: 'role',
      options: { role: botConfig.guildId },
    })
    assert.equal(result.type, 'reply')
    if (result.type === 'reply') {
      assert.include(JSON.stringify(result.message.embeds), '@everyone')
    }
  })
})
