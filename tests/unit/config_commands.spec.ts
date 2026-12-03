import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { commands as configCommands, describeCron } from '#discord/interactions/config'
import { commands as categoryCommands, listLines } from '#discord/interactions/categories'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { SettingsService } from '#services/settings_service'
import { CategoryRepository } from '#services/category_repository'
import { DEFAULT_SETTINGS } from '#settings/schema'
import { SCHEDULE_IDS } from '#services/schedules'
import { AiClient } from '#services/ai/ai_client'
import { Colors, type InteractionResult } from '#types/messages'
import type { CommandContext, SlashCommand } from '#discord/types'
import { createTranslator } from '#lib/i18n'

/** Messages en français (langue par défaut), comme en production sans réglage. */
const fr = () => createTranslator('fr')

const user = { id: '100000000000000002', mention: '<@100000000000000002>' }

class FakeCatalog {
  async assetAccounts() {
    return [
      { id: '1', name: 'Compte courant' },
      { id: '2', name: 'Livret A' },
      { id: '3', name: 'LDDS' },
    ]
  }
  async activeBudgets() {
    return [
      { id: '1', name: 'Courses' },
      { id: '2', name: 'Loisirs' },
    ]
  }
  async budgetByName(name: string) {
    return (
      (await this.activeBudgets()).find((b) => b.name.toLowerCase() === name.toLowerCase()) ?? null
    )
  }
  async expenseAccounts() {
    return [{ id: '10', name: 'Carrefour' }]
  }
  async revenueAccounts() {
    return [{ id: '20', name: 'Employeur' }]
  }
  async bills() {
    return [{ id: '30', name: 'Netflix' }]
  }
  async invalidate() {}
}

class FakeFirefly {}

function command(list: SlashCommand[], name: string): SlashCommand {
  const found = list.find((c) => c.name === name)
  if (!found) throw new Error(`commande ${name} absente`)
  return found
}

const config = command(configCommands, 'config')
const category = command(categoryCommands, 'category')

function run(
  cmd: SlashCommand,
  subcommand: string,
  options: CommandContext['options'] = {}
): Promise<InteractionResult> {
  return cmd.handle({ user, subcommand, options })
}

function embed(result: InteractionResult) {
  if (result.type !== 'reply') throw new Error(`réponse inattendue : ${result.type}`)
  return result.message.embeds[0]
}

function isWarning(result: InteractionResult): boolean {
  return (
    result.type === 'reply' && result.ephemeral === true && embed(result).color === Colors.warning
  )
}

async function setup() {
  app.container.swap(FireflyClient, () => new FakeFirefly() as unknown as FireflyClient)
  app.container.swap(FireflyCatalog, () => new FakeCatalog() as unknown as FireflyCatalog)
  await db.from('settings').delete()
  const settings = await app.container.make(SettingsService)
  settings.invalidate()
  const repository = await app.container.make(CategoryRepository)
  await repository.replaceAll([
    { name: 'Alimentation', budget: 'Courses', merchants: ['Carrefour'] },
    { name: 'Maison', budget: 'Courses', merchants: [] },
    { name: 'Salaire', kind: 'income', sources: ['Employeur'] },
  ])
  return () => app.container.restoreAll()
}

test.group('/config', (group) => {
  group.each.setup(setup)

  test('réservée aux admins', ({ assert }) => {
    assert.equal(config.access, 'admin')
    assert.equal(category.access, 'admin')
    assert.isTrue(config.ephemeral)
    assert.isTrue(category.ephemeral)
  })

  test('salon : modifie une seule clé des salons', async ({ assert }) => {
    const result = await run(config, 'channel', { type: 'reports', channel: '100000000000000010' })
    assert.equal(embed(result).color, Colors.success)
    const settings = await app.container.make(SettingsService)
    assert.deepEqual(await settings.get('channels'), {
      finances: null,
      reports: '100000000000000010',
      logs: null,
    })
    assert.include(embed(result).fields![1].value, '<#100000000000000010>')
  })

  test('seuil invalide : réponse d’erreur, rien d’enregistré', async ({ assert }) => {
    const result = await run(config, 'threshold', { amount: -5 })
    assert.isTrue(isWarning(result))
    const settings = await app.container.make(SettingsService)
    assert.equal(await settings.get('alertThreshold'), DEFAULT_SETTINGS.alertThreshold)
  })

  test('horaire : cron invalide refusé', async ({ assert }) => {
    const result = await run(config, 'schedule', { task: 'triage', cron: '12 10 * *' })
    assert.isTrue(isWarning(result))
    const settings = await app.container.make(SettingsService)
    assert.equal((await settings.get('schedule')).triage, DEFAULT_SETTINGS.schedule.triage)
  })

  test('horaire : cron valide enregistré et planning mis à jour', async ({ assert }) => {
    const result = await run(config, 'schedule', { task: 'triage', cron: '30 9 * * 1' })
    assert.equal(embed(result).color, Colors.success)
    assert.include(embed(result).fields![1].value, 'chaque lundi à 09:30')
    const settings = await app.container.make(SettingsService)
    const schedule = await settings.get('schedule')
    assert.equal(schedule.triage, '30 9 * * 1')
    assert.equal(schedule.check, DEFAULT_SETTINGS.schedule.check)
    const row = await db.from('queue_schedules').where('id', SCHEDULE_IDS.triage).first()
    assert.equal(row?.cron_expression, '30 9 * * 1')
  })

  test('épargne : ajouter (nom Firefly), retirer, retirer absent', async ({ assert }) => {
    const settings = await app.container.make(SettingsService)
    await run(config, 'savings', { action: 'add', account: 'livret a' })
    await run(config, 'savings', { action: 'add', account: 'LDDS' })
    assert.deepEqual(await settings.get('savingsAccounts'), ['Livret A', 'LDDS'])

    await run(config, 'savings', { action: 'remove', account: 'Livret A' })
    assert.deepEqual(await settings.get('savingsAccounts'), ['LDDS'])

    assert.isTrue(isWarning(await run(config, 'savings', { action: 'remove', account: 'PEL' })))
    assert.isTrue(isWarning(await run(config, 'savings', { action: 'add', account: 'PEL' })))
  })

  test('compte courant : doit exister dans Firefly', async ({ assert }) => {
    assert.isTrue(isWarning(await run(config, 'checking-account', { account: 'Inconnu' })))
    await run(config, 'checking-account', { account: 'compte courant' })
    const settings = await app.container.make(SettingsService)
    assert.equal(await settings.get('checkingAccount'), 'Compte courant')
  })

  test('voir : récapitulatif complet', async ({ assert }) => {
    const result = await run(config, 'show')
    const fields = embed(result).fields!
    assert.lengthOf(fields, 11)
    assert.include(fields.find((f) => f.name === 'Planning')!.value, '`12 10 * * 0`')
  })

  test('autocomplétion des comptes filtrée', async ({ assert }) => {
    const choices = await config.autocomplete!('account', 'liv', 'savings')
    assert.deepEqual(choices, [{ name: 'Livret A', value: 'Livret A' }])
  })

  test('IA : usage désactivé et modèle changé, le reste conservé', async ({ assert }) => {
    const result = await run(config, 'ai-usage', {
      usage: 'report',
      enabled: 'false',
      model: 'claude-sonnet-5-5',
    })
    assert.equal(embed(result).color, Colors.success)
    assert.include(embed(result).fields![1].value, '⛔ Bilan mensuel · Claude Sonnet 5.5')
    const settings = await app.container.make(SettingsService)
    const ai = await settings.get('ai')
    assert.isFalse(ai.enabled.report)
    assert.equal(ai.models.report, 'claude-sonnet-5-5')
    assert.equal(ai.models.advice, DEFAULT_SETTINGS.ai.models.advice)

    // Sans modèle : seul l'état change.
    await run(config, 'ai-usage', { usage: 'report', enabled: 'true' })
    const after = await settings.get('ai')
    assert.isTrue(after.enabled.report)
    assert.equal(after.models.report, 'claude-sonnet-5-5')
  })

  test('IA : plafond et seuils des anomalies', async ({ assert }) => {
    const settings = await app.container.make(SettingsService)
    await run(config, 'ai-budget', { amount: 25 })
    await run(config, 'ai-anomalies', { multiplier: 3, window: 5 })
    const ai = await settings.get('ai')
    assert.equal(ai.monthlyBudgetUsd, 25)
    assert.equal(ai.anomalyMultiplier, 3)
    assert.equal(ai.duplicateWindowDays, 5)
  })

  test('IA : valeurs invalides refusées, rien d’enregistré', async ({ assert }) => {
    const budget = await run(config, 'ai-budget', { amount: -1 })
    assert.isTrue(isWarning(budget))
    assert.include(embed(budget).description!, 'Conseils IA : réglages IA invalides')
    assert.isTrue(isWarning(await run(config, 'ai-anomalies', { multiplier: 1, window: 2 })))
    assert.isTrue(isWarning(await run(config, 'ai-anomalies', { multiplier: 2, window: 32 })))
    assert.isTrue(
      isWarning(await run(config, 'ai-usage', { usage: 'report', enabled: 'true', model: 'gpt' }))
    )
    const settings = await app.container.make(SettingsService)
    assert.deepEqual(await settings.get('ai'), DEFAULT_SETTINGS.ai)
  })

  test('IA : état, clé absente et dépense du mois', async ({ assert }) => {
    app.container.swap(
      AiClient,
      () =>
        ({
          isConfigured: false,
          monthSpendMicroUsd: async () => 1_234_567,
          monthBreakdown: async () => [
            { usage: 'advice', calls: 3, costMicroUsd: 1_000_000, cacheReadShare: 0.82 },
          ],
        }) as unknown as AiClient
    )
    const fields = embed(await run(config, 'ai-show')).fields!
    assert.include(fields[0].value, 'ANTHROPIC_API_KEY non défini')
    assert.equal(fields[1].value, '1,23 $US sur un plafond de 10,00 $US')
    assert.equal(fields[2].name, 'Détail du mois')
    // Espaces insécables du formatage français ramenés à des espaces simples.
    const line = fields[2].value.replace(/\s/g, ' ')
    assert.include(line, 'Questions (/conseil) : 3 appels · 1,00 $US · cache 82')
    assert.match(line, /%$/)
    assert.include(fields[3].value, '✅ Questions (/conseil) · Claude Opus 5.5')
    assert.include(fields[3].value, 'Anomalies : 2,5 × la médiane, doublons sur 2 j')
  })

  test('/config : 25 sous-commandes au plus', ({ assert }) => {
    assert.isAtMost(config.subcommands!.length, 25)
  })

  test('cron lisible', ({ assert }) => {
    assert.equal(describeCron('12 10 * * 0', fr()), 'chaque dimanche à 10:12')
    assert.equal(describeCron('7 * * * *', fr()), 'toutes les heures à la minute 7')
    assert.equal(describeCron('40 8 1 * *', fr()), 'le 1 de chaque mois à 08:40')
    assert.equal(describeCron('0 9 * * *', fr()), 'tous les jours à 09:00')
  })
})

test.group('/category', (group) => {
  group.each.setup(setup)

  test('ajouter : budget Firefly résolu, doublon refusé', async ({ assert }) => {
    const result = await run(category, 'add', { name: 'Sorties', budget: 'loisirs' })
    assert.include(embed(result).description!, '/categorie sync')
    const repository = await app.container.make(CategoryRepository)
    const added = (await repository.load()).categories.find((c) => c.name === 'Sorties')
    assert.equal(added?.budget, 'Loisirs')

    assert.isTrue(isWarning(await run(category, 'add', { name: 'sorties' })))
    assert.isTrue(isWarning(await run(category, 'add', { name: 'X', budget: 'Inconnu' })))
  })

  test('rattacher : signale le déplacement depuis l’ancienne catégorie', async ({ assert }) => {
    const result = await run(category, 'attach', {
      name: 'Maison',
      type: 'merchant',
      value: 'Carrefour',
    })
    assert.include(embed(result).description!, '« Alimentation »')
    const repository = await app.container.make(CategoryRepository)
    const [alimentation, maison] = (await repository.load()).categories
    assert.deepEqual(alimentation.merchants, [])
    assert.deepEqual(maison.merchants, ['Carrefour'])
  })

  test('repli : un seul par budget, refusé sans budget', async ({ assert }) => {
    await run(category, 'fallback', { name: 'Alimentation', enabled: 'true' })
    await run(category, 'fallback', { name: 'Maison', enabled: 'true' })
    const repository = await app.container.make(CategoryRepository)
    assert.deepEqual(
      (await repository.load()).categories.map((c) => c.fallback),
      [false, true, false]
    )
    assert.isTrue(isWarning(await run(category, 'fallback', { name: 'Salaire', enabled: 'true' })))
  })

  test('détacher : retire la correspondance, erreur si absente', async ({ assert }) => {
    const result = await run(category, 'detach', { type: 'source', value: 'employeur' })
    assert.include(embed(result).title!, 'Salaire')
    const repository = await app.container.make(CategoryRepository)
    assert.deepEqual((await repository.load()).categories[2].sources, [])
    assert.isTrue(isWarning(await run(category, 'detach', { type: 'source', value: 'X' })))
  })

  test('liste : dépenses par budget puis revenus', async ({ assert }) => {
    const repository = await app.container.make(CategoryRepository)
    const lines = listLines((await repository.load()).categories, fr())
    assert.equal(lines[0], '__Courses__')
    assert.include(lines.join('\n'), '__Revenus__')
    const result = await run(category, 'list')
    assert.include(embed(result).description!, '**Alimentation**')
  })

  test('autocomplétion : union préfixée pour rattacher, catégories pour nom', async ({
    assert,
  }) => {
    const all = await category.autocomplete!('value', '', 'attach')
    assert.deepEqual(
      all.map((c) => c.name),
      ['Commerçant · Carrefour', 'Source · Employeur', 'Abonnement · Netflix']
    )
    assert.deepEqual(await category.autocomplete!('value', 'net', 'attach'), [
      { name: 'Abonnement · Netflix', value: 'Netflix' },
    ])
    const names = await category.autocomplete!('name', 'ali', 'show')
    assert.deepEqual(names, [{ name: 'Alimentation', value: 'Alimentation' }])
  })
})
