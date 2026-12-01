import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { ApplicationCommandOptionType } from 'discord.js'
import app from '@adonisjs/core/services/app'
import { createTranslator } from '#lib/i18n'
import { budgetAlertMessage } from '#embeds/budget_alert'
import { pendingAlert } from '#embeds/transaction_alert'
import { monthlyReportMessage } from '#embeds/monthly_report'
import { computeReport } from '#features/monthly_report'
import { buildCommandsBody } from '#discord/command_localization'
import { loadInteractions } from '#discord/registry'
import { LOCALES } from '#settings/schema'
import type { Transaction } from '#types/firefly'

type Messages = Record<string, string>

function flatten(value: unknown, prefix = '', into: Messages = {}): Messages {
  if (typeof value === 'string') {
    into[prefix] = value
    return into
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    flatten(child, prefix ? `${prefix}.${key}` : key, into)
  }
  return into
}

async function languageFiles(locale: string): Promise<Map<string, Messages>> {
  const dir = join(app.languageFilesPath(), locale)
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort()
  const result = new Map<string, Messages>()
  for (const file of files) {
    result.set(file, flatten(JSON.parse(await readFile(join(dir, file), 'utf8'))))
  }
  return result
}

const transaction: Transaction = {
  transaction_journal_id: '101',
  group_id: '55',
  type: 'withdrawal',
  date: '2026-10-05T12:00:00+02:00',
  amount: '1234.56',
  description: 'PAIEMENT PAR CARTE X3531 CARREFOUR CITY 12/10',
  source_id: '1',
  source_name: 'Compte courant',
  destination_id: '9',
  destination_name: 'CARREFOUR CITY',
  budget_id: null,
  budget_name: null,
  bill_id: null,
  bill_name: null,
}

test.group('i18n / fichiers de langue', () => {
  test('mêmes fichiers et mêmes clés en français et en anglais', async ({ assert }) => {
    const fr = await languageFiles('fr')
    const en = await languageFiles('en')
    assert.deepEqual([...en.keys()], [...fr.keys()])
    for (const [file, messages] of fr) {
      const english = en.get(file)!
      assert.deepEqual(
        Object.keys(english).filter((k) => !(k in messages)),
        [],
        `clés anglaises absentes du français (${file})`
      )
      assert.deepEqual(
        Object.keys(messages).filter((k) => !(k in english)),
        [],
        `clés françaises absentes de l’anglais (${file})`
      )
    }
  })

  test('chaque message est une syntaxe ICU valide', async ({ assert }) => {
    for (const locale of LOCALES) {
      const tr = createTranslator(locale)
      for (const [file, messages] of await languageFiles(locale)) {
        for (const [key, message] of Object.entries(messages)) {
          try {
            tr.i18n.formatRawMessage(message, {})
          } catch (error) {
            // Seule une variable non fournie est attendue ici, pas une erreur de syntaxe.
            assert.match(String(error), /not provided/, `${locale}/${file} : ${key}`)
          }
        }
      }
    }
  })
})

test.group('i18n / formats', () => {
  test('montants : français inchangé, anglais avec le symbole devant', ({ assert }) => {
    assert.equal(createTranslator('fr').money(1234.56), '1 234,56 €')
    assert.equal(createTranslator('en').money(1234.56), '€1,234.56')
    assert.equal(createTranslator('fr').money('-50'), '-50,00 €')
    assert.equal(createTranslator('fr', 'USD').money(10), '10,00 $US')
    assert.equal(createTranslator('fr').moneyTick(1234.6), '1 235 €')
    assert.equal(createTranslator('en').moneyTick(1234.6), '€1,235')
  })

  test('pourcentages, dates et mois', ({ assert }) => {
    const fr = createTranslator('fr')
    const en = createTranslator('en')
    assert.equal(fr.percent(0.452), '45,2 %')
    assert.equal(en.percent(0.452), '45.2%')
    assert.equal(fr.signedPercent(25), '+25 %')
    assert.equal(en.signedPercent(-25), '-25%')
    assert.equal(fr.date('2026-10-05T12:00:00+02:00'), '05/10/2026')
    assert.equal(en.date('2026-10-05T12:00:00+02:00'), 'Oct 5, 2026')
    assert.equal(fr.month('2026-10'), 'octobre 2026')
    assert.equal(en.month('2026-10'), 'October 2026')
    assert.equal(fr.shortMonth('2026-11'), 'nov. 26')
    assert.equal(en.shortMonth('2026-11-30'), 'Nov 26')
  })
})

test.group('i18n / messages', () => {
  test('alerte de budget en anglais', ({ assert }) => {
    const message = budgetAlertMessage(
      { id: '1', name: 'Courses', spent: 330, limit: 300, ratio: 1.1 },
      100,
      '2026-10',
      [{ date: '2026-10-05', description: 'Carrefour', amount: 120 }],
      createTranslator('en')
    )
    const embed = message.embeds[0]
    assert.equal(embed.title, '🔴 Budget Courses: 110.0%')
    assert.include(embed.description!, 'October 2026')
    assert.deepEqual(
      embed.fields!.map((f) => f.name),
      ['Spent', 'Limit', 'Over budget', 'Largest expenses this month']
    )
    assert.equal(embed.fields![0].value, '€330.00')
  })

  test('alerte de transaction en anglais, nom de budget non traduit', ({ assert }) => {
    const message = pendingAlert(
      transaction,
      { budgets: [{ id: '1', name: 'Courses' }], categories: [] },
      ['no_budget', 'raw_label'],
      createTranslator('en')
    )
    assert.equal(message.embeds[0].description, 'To sort: no budget, raw label.')
    assert.include(message.embeds[0].title!, '€1,234.56')
    const select = message.components![0][0]
    assert.equal(select.kind === 'select' && select.placeholder, 'Choose a budget')
    assert.equal(select.kind === 'select' && select.options[0].label, 'Courses')
    const buttons = message.components!.at(-1)!.map((c) => (c.kind === 'select' ? null : c.label))
    assert.deepEqual(buttons, ['Create a rule', 'Ignore', 'View in Firefly'])
  })

  test('rapport mensuel en français identique au script d’origine', ({ assert }) => {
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
    const embed = monthlyReportMessage(report, fr).embeds[0]
    assert.equal(embed.title, '📊 Bilan octobre 2026')
    assert.deepEqual(
      embed.fields!.map((f) => [f.name, f.value]),
      [
        ['Revenus', '2 500,00 €'],
        ['Dépenses', '1 500,00 € (+25 %)'],
        ['Épargne nette', '600,00 € (24 % des revenus)'],
        ['Solde du mois', '**1 000,00 €**'],
        ['Par budget', '- Courses : 400,00 € (+25 %)\n- (sans budget) : 80,00 €'],
        ['Top dépenses', '- Carrefour : 250,00 €'],
      ]
    )
  })

  test('rapport mensuel en anglais', ({ assert }) => {
    const en = createTranslator('en')
    const report = computeReport(
      {
        month: '2026-10',
        income: [{ name: 'Salary', amount: 2500 }],
        expenses: [{ name: 'EUR', amount: 1500 }],
        previousExpenses: [{ name: 'EUR', amount: 1200 }],
        budgets: [],
        noBudget: [{ name: 'EUR', amount: 80 }],
        previousBudgets: [],
        expenseAccounts: [],
        savings: 600,
      },
      en
    )
    const embed = monthlyReportMessage(report, en).embeds[0]
    assert.equal(embed.title, '📊 Summary for October 2026')
    assert.equal(embed.fields![1].value, '€1,500.00 (+25%)')
    assert.equal(embed.fields![2].value, '€600.00 (24% of income)')
    assert.equal(embed.fields![4].value, '- (no budget): €80.00')
  })
})

test.group('i18n / commandes slash', () => {
  interface ApiItem {
    name: string
    description?: string
    name_localizations?: Record<string, string | null> | null
    description_localizations?: Record<string, string | null> | null
    options?: unknown[]
    type?: number
  }

  test('noms par défaut anglais, traduits en français', async ({ assert }) => {
    const { commands } = await loadInteractions()
    const body = buildCommandsBody(commands)
    const byName = new Map(body.map((c) => [c.name, c]))

    for (const name of ['balance', 'report', 'sort', 'expense', 'config', 'category']) {
      assert.isTrue(byName.has(name), name)
    }
    assert.equal(byName.get('balance')!.name_localizations!.fr, 'solde')
    assert.equal(byName.get('category')!.name_localizations!.fr, 'categorie')
    assert.equal(byName.get('balance')!.description, 'Balance of each account and net worth')
    assert.equal(
      byName.get('balance')!.description_localizations!.fr,
      'Solde de chaque compte et patrimoine net'
    )

    const validName = /^[-_a-z0-9]{1,32}$/
    const check = (item: ApiItem) => {
      assert.match(item.name, validName, item.name)
      for (const locale of ['en-US', 'en-GB', 'fr']) {
        assert.match(item.name_localizations?.[locale] ?? '', validName, `${item.name} ${locale}`)
        const description = item.description_localizations?.[locale] ?? ''
        assert.isTrue(
          description.length >= 1 && description.length <= 100,
          `${item.name} ${locale}`
        )
      }
      for (const option of (item.options ?? []) as ApiItem[]) check(option)
    }
    for (const command of body) check(command)

    const subcommands = (byName.get('config')!.options ?? []) as ApiItem[]
    assert.equal(
      subcommands.find((s) => s.name === 'checking-account')!.name_localizations!.fr,
      'compte-courant'
    )
  })

  test('chaque nom par défaut est le nom anglais de commands.json, avec sa traduction fr', async ({
    assert,
  }) => {
    const en = (await languageFiles('en')).get('commands.json')!
    const fr = (await languageFiles('fr')).get('commands.json')!
    const { commands } = await loadInteractions()
    const body = buildCommandsBody(commands) as ApiItem[]

    const expectNames = (item: ApiItem, path: string) => {
      assert.equal(en[`${path}.name`], item.name, `${path} (en)`)
      assert.isDefined(fr[`${path}.name`], `${path} (fr)`)
      assert.equal(item.name_localizations?.fr, fr[`${path}.name`], `${path} (fr)`)
    }
    const expectOptions = (options: ApiItem[], ownPath: string, sharedPath: string) => {
      for (const option of options) {
        const own = `${ownPath}.options.${option.name}`
        expectNames(option, en[`${own}.name`] ? own : `${sharedPath}.options.${option.name}`)
      }
    }

    for (const command of body) {
      const path = command.name
      expectNames(command, path)
      const options = (command.options ?? []) as ApiItem[]
      const subcommands = options.filter((o) => o.type === ApplicationCommandOptionType.Subcommand)
      if (!subcommands.length) expectOptions(options, path, path)
      for (const sub of subcommands) {
        const subPath = `${path}.subcommands.${sub.name}`
        expectNames(sub, subPath)
        expectOptions((sub.options ?? []) as ApiItem[], subPath, path)
      }
    }
  })

  test('choix traduits', async ({ assert }) => {
    const { commands } = await loadInteractions()
    const config = buildCommandsBody(commands).find((c) => c.name === 'config')!
    const savings = (config.options as any[]).find((s) => s.name === 'savings')
    const action = savings.options.find((o: any) => o.name === 'action')
    assert.deepEqual(
      action.choices.map((c: any) => [c.value, c.name, c.name_localizations.fr]),
      [
        ['add', 'add', 'ajouter'],
        ['remove', 'remove', 'retirer'],
        ['clear', 'clear', 'vider'],
      ]
    )
  })
})
