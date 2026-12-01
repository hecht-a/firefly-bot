import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import {
  GoalError,
  accountNetTransfers,
  formatGoalsContext,
  monthsUntil,
  projectProgress,
  reduceProgress,
  savingsProgress,
  spentOn,
  validateGoalInput,
  type GoalInput,
} from '#features/goals'
import Goal from '#models/goal'
import { commands as goalCommands } from '#discord/interactions/goals'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import { SettingsService } from '#services/settings_service'
import { createTranslator } from '#lib/i18n'
import { Colors, type InteractionResult } from '#types/messages'
import type { CommandContext } from '#discord/types'
import type { Transaction } from '#types/firefly'

const fr = () => createTranslator('fr')
const user = { id: '100000000000000002', mention: '<@100000000000000002>' }
const NOW = '2026-12-10'

function tx(partial: Partial<Transaction>): Transaction {
  return {
    transaction_journal_id: '1',
    group_id: '1',
    type: 'withdrawal',
    date: '2026-12-05',
    amount: '10.00',
    description: 'x',
    source_id: '1',
    source_name: 'Compte courant',
    destination_id: '9',
    destination_name: 'Commerçant',
    budget_id: null,
    budget_name: null,
    category_id: null,
    category_name: null,
    bill_id: null,
    bill_name: null,
    ...partial,
  }
}

/* ------------------------------------------------------------------ */
/* Faux Firefly                                                         */
/* ------------------------------------------------------------------ */

const ACCOUNTS = [
  { id: '1', name: 'Compte courant', balance: '1500.00' },
  { id: '2', name: 'Livret A', balance: '800.00' },
  { id: '3', name: 'LDDS', balance: '300.00' },
]

class FakeFirefly {
  async listAccounts() {
    return ACCOUNTS.map((a) => ({
      type: 'accounts',
      id: a.id,
      attributes: { name: a.name, type: 'asset', active: true, current_balance: a.balance },
    }))
  }
  async listTransactions() {
    return [
      tx({ amount: '120.00', budget_name: 'Loisirs', category_name: 'Restaurants' }),
      tx({ amount: '30.00', budget_name: 'Loisirs', category_name: 'Cinéma' }),
      tx({ amount: '200.00', budget_name: 'Courses', category_name: 'Alimentation' }),
    ]
  }
  async listAccountTransactions(accountId: string) {
    const transfers: Record<string, Transaction[]> = {
      // Livret A : +300 depuis le courant, -50 vers le courant, +100 depuis LDDS (neutre au total).
      '2': [
        tx({ type: 'transfer', amount: '300', source_id: '1', destination_id: '2' }),
        tx({ type: 'transfer', amount: '50', source_id: '2', destination_id: '1' }),
        tx({
          type: 'transfer',
          amount: '100',
          source_id: '3',
          source_name: 'LDDS',
          destination_id: '2',
          destination_name: 'Livret A',
        }),
      ],
      '3': [
        tx({ type: 'transfer', amount: '80', source_id: '1', destination_id: '3' }),
        tx({
          type: 'transfer',
          amount: '100',
          source_id: '3',
          source_name: 'LDDS',
          destination_id: '2',
          destination_name: 'Livret A',
        }),
      ],
    }
    return transfers[accountId] ?? []
  }
}

class FakeCatalog {
  async assetAccounts() {
    return ACCOUNTS.map((a) => ({ id: a.id, name: a.name }))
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
  async categories() {
    return [
      { id: '1', name: 'Restaurants' },
      { id: '2', name: 'Alimentation' },
    ]
  }
  async categoryByName(name: string) {
    return (
      (await this.categories()).find((c) => c.name.toLowerCase() === name.toLowerCase()) ?? null
    )
  }
}

const goal = goalCommands.find((c) => c.name === 'goal')!

function run(subcommand: string, options: CommandContext['options'] = {}) {
  return goal.handle({ user, subcommand, options })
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

function code(input: GoalInput): string | null {
  try {
    validateGoalInput(input, NOW)
    return null
  } catch (error) {
    if (error instanceof GoalError) return error.code
    throw error
  }
}

/* ------------------------------------------------------------------ */
/* Calculs                                                              */
/* ------------------------------------------------------------------ */

test.group('Objectifs / avancement', () => {
  test('épargne : ratio épargné / objectif', ({ assert }) => {
    assert.deepEqual(savingsProgress(250, 500), {
      type: 'savings',
      saved: 250,
      target: 500,
      ratio: 0.5,
    })
  })

  test('épargne vers un compte : entrants moins sortants', ({ assert }) => {
    const transfers = [
      tx({ type: 'transfer', amount: '300', source_id: '1', destination_id: '2' }),
      tx({ type: 'transfer', amount: '50', source_id: '2', destination_id: '1' }),
    ]
    assert.equal(accountNetTransfers('2', transfers), 250)
  })

  test('mois restants : ce mois = 1, passé = 0', ({ assert }) => {
    assert.equal(monthsUntil(NOW, '2027-06-30'), 6)
    assert.equal(monthsUntil(NOW, '2026-12-31'), 1)
    assert.equal(monthsUntil(NOW, '2026-12-01'), 0)
  })

  test('projet avec compte : solde / montant et rythme nécessaire', ({ assert }) => {
    const progress = projectProgress(2000, 800, '2027-06-30', NOW)
    assert.equal(progress.type, 'project')
    if (progress.type !== 'project') return
    assert.equal(progress.ratio, 0.4)
    assert.equal(progress.monthlyNeeded, 200)
    assert.isFalse(progress.reached)
    assert.isFalse(progress.overdue)
  })

  test('projet sans compte : montant / mois restants, pas de ratio', ({ assert }) => {
    const progress = projectProgress(1200, null, '2027-06-30', NOW)
    if (progress.type !== 'project') throw new Error('type')
    assert.isNull(progress.ratio)
    assert.equal(progress.monthlyNeeded, 200)
  })

  test('projet atteint, projet en retard', ({ assert }) => {
    const reached = projectProgress(500, 600, '2027-06-30', NOW)
    assert.isTrue(reached.type === 'project' && reached.reached)
    const late = projectProgress(500, 100, '2026-11-30', NOW)
    assert.isTrue(late.type === 'project' && late.overdue && late.monthlyNeeded === 400)
  })

  test('plafond : dépensé par budget ou catégorie, projection fin de mois', ({ assert }) => {
    const withdrawals = [
      tx({ amount: '120.00', budget_name: 'Loisirs', category_name: 'Restaurants' }),
      tx({ amount: '30.00', budget_name: 'loisirs', category_name: 'Cinéma' }),
      tx({ type: 'deposit', amount: '500', budget_name: 'Loisirs' }),
    ]
    assert.equal(spentOn(withdrawals, 'budget', 'Loisirs'), 150)
    assert.equal(spentOn(withdrawals, 'category', 'restaurants'), 120)

    // 10 décembre, 31 jours : 150 / 10 × 31 = 465
    const progress = reduceProgress(150, 300, NOW)
    assert.deepEqual(progress, {
      type: 'reduce',
      spent: 150,
      cap: 300,
      ratio: 0.5,
      projected: 465,
      over: false,
      projectedOver: true,
    })
    assert.isTrue((reduceProgress(310, 300, NOW) as { over: boolean }).over)
  })

  test('contexte compact pour l’IA', ({ assert }) => {
    const tr = fr()
    const make = (fields: Partial<Goal>) => Object.assign(new Goal(), fields)
    const text = formatGoalsContext(
      [
        {
          goal: make({
            id: 1,
            type: 'reduce',
            label: 'Resto',
            target: 'Restaurants',
            targetKind: 'category',
          }),
          progress: reduceProgress(120, 150, NOW),
        },
        {
          goal: make({ id: 2, type: 'free', label: 'Moins de livraisons' }),
          progress: { type: 'free' },
        },
      ],
      tr,
      NOW
    )
    assert.equal(
      text,
      [
        'Objectifs (avancement au 10/12/2026) :',
        '- #1 [Plafond de dépense] Resto (catégorie Restaurants) : 120,00 € dépensés sur 150,00 € ce mois (80,0 %), projection fin de mois : 372,00 €, au-dessus du plafond',
        '- #2 [Texte libre] Moins de livraisons : objectif libre, sans suivi chiffré',
      ].join('\n')
    )
    assert.equal(formatGoalsContext([], tr, NOW), 'Aucun objectif déclaré.')
  })
})

/* ------------------------------------------------------------------ */
/* Validation                                                           */
/* ------------------------------------------------------------------ */

test.group('Objectifs / validation', () => {
  test('cas valides', ({ assert }) => {
    assert.isNull(code({ type: 'savings', label: 'Épargne', amount: 500 }))
    assert.isNull(code({ type: 'savings', label: 'Épargne', amount: 500, account: 'Livret A' }))
    assert.isNull(code({ type: 'project', label: 'Voyage', amount: 2000, dueDate: '2027-06-30' }))
    assert.isNull(code({ type: 'reduce', label: 'Resto', amount: 150, category: 'Restaurants' }))
    assert.isNull(code({ type: 'free', label: 'Cuisiner plus' }))
    assert.deepEqual(
      validateGoalInput({ type: 'reduce', label: ' R ', amount: 1, budget: 'B' }, NOW),
      {
        type: 'reduce',
        label: 'R',
        amount: 1,
        target: 'B',
        targetKind: 'budget',
        dueDate: null,
      }
    )
  })

  test('cas invalides', ({ assert }) => {
    assert.equal(code({ type: 'other', label: 'x' }), 'invalidType')
    assert.equal(code({ type: 'free', label: '  ' }), 'labelRequired')
    assert.equal(code({ type: 'savings', label: 'x' }), 'amountRequired')
    assert.equal(code({ type: 'savings', label: 'x', amount: -5 }), 'amountRequired')
    assert.equal(code({ type: 'savings', label: 'x', amount: 5, budget: 'B' }), 'notApplicable')
    assert.equal(code({ type: 'project', label: 'x', amount: 5 }), 'dueDateRequired')
    assert.equal(
      code({ type: 'project', label: 'x', amount: 5, dueDate: '2027-02-30' }),
      'dueDateInvalid'
    )
    assert.equal(code({ type: 'project', label: 'x', amount: 5, dueDate: NOW }), 'dueDatePast')
    assert.equal(code({ type: 'reduce', label: 'x', amount: 5 }), 'targetRequired')
    assert.equal(
      code({ type: 'reduce', label: 'x', amount: 5, budget: 'B', category: 'C' }),
      'targetConflict'
    )
    assert.equal(code({ type: 'free', label: 'x', amount: 5 }), 'notApplicable')
  })
})

/* ------------------------------------------------------------------ */
/* Commande /goal                                                       */
/* ------------------------------------------------------------------ */

test.group('/goal', (group) => {
  group.each.setup(async () => {
    app.container.swap(FireflyClient, () => new FakeFirefly() as unknown as FireflyClient)
    app.container.swap(FireflyCatalog, () => new FakeCatalog() as unknown as FireflyCatalog)
    await db.from('goals').delete()
    await db.from('settings').delete()
    const settings = await app.container.make(SettingsService)
    settings.invalidate()
    await settings.set('savingsAccounts', ['Livret A', 'LDDS'])
    return () => app.container.restoreAll()
  })

  test('accessible au rôle autorisé, réponse visible', ({ assert }) => {
    assert.equal(goal.access, 'actor')
    assert.isFalse(goal.ephemeral)
  })

  test('ajouter : cible résolue dans Firefly, erreurs traduites', async ({ assert }) => {
    const result = await run('add', {
      type: 'reduce',
      label: 'Resto',
      amount: 150,
      category: 'restaurants',
    })
    assert.equal(embed(result).color, Colors.success)
    const saved = await Goal.firstOrFail()
    assert.equal(saved.target, 'Restaurants')
    assert.equal(saved.targetKind, 'category')
    assert.equal(saved.amount, 150)
    assert.equal(saved.createdBy, user.id)

    const unknown = await run('add', { type: 'reduce', label: 'x', amount: 1, budget: 'Inconnu' })
    assert.isTrue(isWarning(unknown))
    assert.equal(embed(unknown).description, '⚠️ Budget « Inconnu » introuvable dans Firefly.')

    const extra = await run('add', { type: 'free', label: 'x', amount: 10 })
    assert.equal(
      embed(extra).description,
      '⚠️ L’option `montant` ne s’applique pas à un objectif « Texte libre ».'
    )
    assert.isTrue(isWarning(await run('add', { type: 'project', label: 'x', amount: 10 })))
    assert.lengthOf(await Goal.all(), 1)
  })

  test('liste : avancement de chaque type', async ({ assert }) => {
    await run('add', { type: 'savings', label: 'Épargne totale', amount: 500 })
    await run('add', { type: 'savings', label: 'Livret', amount: 400, account: 'livret a' })
    await run('add', {
      'type': 'project',
      'label': 'Voyage',
      'amount': 2000,
      'account': 'Livret A',
      'due-date': '2099-06-30',
    })
    await run('add', { type: 'reduce', label: 'Loisirs', amount: 1000, budget: 'Loisirs' })
    await run('add', { type: 'free', label: 'Cuisiner plus' })

    const result = await run('list')
    assert.isUndefined(result.type === 'reply' ? result.ephemeral : undefined)
    const description = embed(result).description!
    // Total : Livret A +300 -50, LDDS +80, transfert LDDS → Livret A neutre = 330
    assert.include(description, '330,00 € épargnés sur 500,00 € ce mois (66,0 %)')
    // Livret A seul : +300 -50 +100 = 350
    assert.include(description, '350,00 € épargnés sur 400,00 € ce mois (87,5 %)')
    assert.include(description, '800,00 € sur 2 000,00 € (40,0 %)')
    assert.include(description, '150,00 € dépensés sur 1 000,00 € ce mois (15,0 %)')
    assert.include(description, 'objectif libre, sans suivi chiffré')
    assert.include(description, '`████░░░░░░`')
    assert.match(
      description,
      /\*\*#\d+ · Épargne totale\*\* — Épargne mensuelle · comptes d’épargne/
    )
  })

  test('liste vide', async ({ assert }) => {
    assert.include(embed(await run('list')).description!, 'Aucun objectif')
  })

  test('supprimer, autocomplétion des objectifs', async ({ assert }) => {
    await run('add', { type: 'free', label: 'Cuisiner plus' })
    const [saved] = await Goal.all()
    const choices = await goal.autocomplete!('id', 'cuis', 'remove')
    assert.deepEqual(choices, [{ name: `#${saved.id} · Cuisiner plus`, value: String(saved.id) }])

    const result = await run('remove', { id: String(saved.id) })
    assert.equal(embed(result).color, Colors.success)
    assert.lengthOf(await Goal.all(), 0)
    assert.isTrue(isWarning(await run('remove', { id: String(saved.id) })))
  })

  test('autocomplétion des comptes, budgets et catégories', async ({ assert }) => {
    assert.deepEqual(await goal.autocomplete!('account', 'liv', 'add'), [
      { name: 'Livret A', value: 'Livret A' },
    ])
    assert.deepEqual(await goal.autocomplete!('budget', 'cou', 'add'), [
      { name: 'Courses', value: 'Courses' },
    ])
    assert.deepEqual(await goal.autocomplete!('category', 'rest', 'add'), [
      { name: 'Restaurants', value: 'Restaurants' },
    ])
  })
})
