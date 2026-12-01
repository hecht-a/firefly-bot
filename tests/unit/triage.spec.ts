import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import Triage, { recurringMerchants } from '#features/triage'
import { triageMessage } from '#embeds/triage'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import type { Transaction } from '#types/firefly'
import { createTranslator } from '#lib/i18n'

/** Messages en français (langue par défaut), comme en production sans réglage. */
const fr = () => createTranslator('fr')

let nextId = 1

function tx(overrides: Partial<Transaction>): Transaction {
  const id = String(nextId++)
  return {
    transaction_journal_id: id,
    group_id: id,
    type: 'withdrawal',
    date: '2026-11-20T00:00:00+01:00',
    amount: '10.00',
    description: 'Lidl',
    source_id: '1',
    source_name: 'Compte Courant Crédit Agricole',
    destination_id: '9',
    destination_name: 'Lidl',
    budget_id: '5',
    budget_name: 'Courses',
    bill_id: null,
    bill_name: null,
    ...overrides,
  }
}

test.group('triage / commerçants récurrents', () => {
  test('≥ 2 paiements carte, triés par nombre, montants cumulés', ({ assert }) => {
    const result = recurringMerchants([
      tx({ description: 'PAIEMENT PAR CARTE X3531 LIDL 01/11', amount: '-12.50' }),
      tx({ description: 'PAIEMENT PAR CARTE X3531 LIDL 08/11', amount: '7.50' }),
      tx({ description: 'PAIEMENT PAR CARTE X3531 SNCF 02/11' }),
      tx({ description: 'PAIEMENT PAR CARTE X3531 TOTAL 03/11' }),
      tx({ description: 'PAIEMENT PAR CARTE X3531 TOTAL 10/11' }),
      tx({ description: 'PAIEMENT PAR CARTE X3531 TOTAL 17/11' }),
      tx({ description: 'PRELEVEMENT FREE MOBILE' }),
      tx({ description: 'PRELEVEMENT FREE MOBILE' }),
    ])
    assert.deepEqual(result, [
      { keyword: 'TOTAL', count: 3, total: 30 },
      { keyword: 'LIDL', count: 2, total: 20 },
    ])
  })
})

test.group('triage / message', () => {
  test('rien à trier', ({ assert }) => {
    const message = triageMessage(
      {
        days: 60,
        since: '2026-09-28',
        noBudget: [],
        raw: [],
        unknown: [],
        suggestions: [],
      },
      fr()
    )
    assert.equal(message.channel, 'finances')
    assert.equal(message.embeds[0].title, '🧹 Firefly : rien à trier')
    assert.isUndefined(message.components)
  })

  test('une transaction sans budget et brute ne compte qu’une fois', ({ assert }) => {
    const both = tx({ budget_id: null, description: 'PAIEMENT PAR CARTE X3531 LIDL 01/11' })
    const message = triageMessage(
      {
        days: 60,
        since: '2026-09-28',
        noBudget: [both],
        raw: [both],
        unknown: [],
        suggestions: [{ keyword: 'LIDL', count: 2, total: 20 }],
      },
      fr()
    )
    assert.equal(message.embeds[0].title, '🧹 Firefly : 1 transaction(s) à trier')
    const [buttons, links] = message.components!
    assert.deepEqual(
      buttons.map((c) => c.kind === 'button' && c.customId),
      ['trule:LIDL']
    )
    assert.deepEqual(
      links.map((c) => c.kind),
      ['link', 'link']
    )
  })

  test('au plus 20 boutons commerçants sur 4 lignes, plus la ligne de liens', ({ assert }) => {
    const suggestions = Array.from({ length: 30 }, (_, i) => ({
      keyword: `SHOP ${i}`,
      count: 2,
      total: 4,
    }))
    const message = triageMessage(
      {
        days: 60,
        since: '2026-09-28',
        noBudget: [tx({ budget_id: null })],
        raw: [],
        unknown: [],
        suggestions,
      },
      fr()
    )
    const rows = message.components!
    assert.lengthOf(rows, 5)
    assert.equal(rows.slice(0, 4).flat().length, 20)
    assert.isTrue(rows[4].every((c) => c.kind === 'link'))
  })
})

test.group('triage / build', (group) => {
  group.each.setup(() => {
    const transactions = [
      tx({ budget_id: null, description: 'PAIEMENT PAR CARTE X3531 LIDL 01/11' }),
      tx({ description: 'PAIEMENT PAR CARTE X3531 LIDL 08/11' }),
      tx({ description: 'PAIEMENT PAR CARTE X3531 TOTAL 03/11' }),
      tx({ description: 'PAIEMENT PAR CARTE X3531 TOTAL 10/11' }),
      tx({ destination_name: '(unknown destination)' }),
    ]
    const firefly = {
      async listTransactions({ type }: { type: string }) {
        return type === 'withdrawal' ? transactions : []
      },
      async listRulesInGroup() {
        return [
          {
            type: 'rules',
            id: '1',
            attributes: {
              title: 'Total',
              triggers: [{ type: 'description_contains', value: 'total' }],
            },
          },
        ]
      },
    }
    app.container.swap(FireflyClient, () => firefly as unknown as FireflyClient)
    app.container.swap(
      FireflyCatalog,
      () => ({ ruleGroupId: async () => '2' }) as unknown as FireflyCatalog
    )
    return () => {
      app.container.restore(FireflyClient)
      app.container.restore(FireflyCatalog)
    }
  })

  test('exclut les commerçants déjà couverts par une règle Libellés', async ({ assert }) => {
    const triage = await app.container.make(Triage)
    const suggestions = await triage.suggestions()
    assert.deepEqual(
      suggestions.map((s) => s.keyword),
      ['LIDL']
    )
  })

  test('compte sans budget, bruts et sans compte', async ({ assert }) => {
    const triage = await app.container.make(Triage)
    const message = await triage.build()
    const description = message.embeds[0].description!
    assert.include(description, '**1** dépense(s) sans budget')
    assert.include(description, '**4** libellé(s) brut(s)')
    assert.include(description, '**1** sans compte')
  })
})
