import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { RuleCreator, MissingRuleGroupError, budgetRule, labelsRule } from '#features/rules'
import { FireflyClient } from '#services/firefly_client'
import { FireflyCatalog } from '#services/firefly_catalog'
import type { Resource, Rule } from '#types/firefly'

/**
 * Faux client Firefly : enregistre les règles créées et les déclenchements.
 */
class FakeFirefly {
  created: Rule[] = []
  triggered: { id: string; start: string; end: string }[] = []
  existing: Record<string, Resource<Rule>[]> = {}

  async listRulesInGroup(groupId: string) {
    return this.existing[groupId] ?? []
  }

  async createRule(rule: Rule) {
    this.created.push(rule)
    return { type: 'rules', id: String(100 + this.created.length), attributes: rule }
  }

  async triggerRule(id: string, params: { start: string; end: string }) {
    this.triggered.push({ id, ...params })
  }
}

class FakeCatalog {
  constructor(private readonly groups: Record<string, string>) {}
  async ruleGroupId(title: string) {
    return this.groups[title] ?? null
  }
}

const applyOn = { start: '2026-11-01', end: '2026-11-03' }

test.group('rules / payloads', () => {
  test('règle Libellés pour un paiement carte', ({ assert }) => {
    const rule = labelsRule('2', {
      cleanName: 'Carrefour City',
      keyword: 'CARREFOUR CITY',
      rawDescription: 'PAIEMENT PAR CARTE X3531 CARREFOUR CITY 02/11',
      applyOn,
    })
    assert.deepEqual(rule, {
      title: 'Carrefour City (paiement CARREFOUR CITY)',
      rule_group_id: '2',
      trigger: 'store-journal',
      active: true,
      strict: true,
      stop_processing: true,
      triggers: [
        {
          type: 'description_starts',
          value: 'PAIEMENT PAR CARTE',
          active: true,
          stop_processing: false,
          prohibited: false,
        },
        {
          type: 'description_contains',
          value: 'CARREFOUR CITY',
          active: true,
          stop_processing: false,
          prohibited: false,
        },
      ],
      actions: [
        {
          type: 'set_destination_account',
          value: 'Carrefour City',
          active: true,
          stop_processing: false,
        },
        { type: 'set_description', value: 'Carrefour City', active: true, stop_processing: false },
      ],
    })
  })

  test('règle Libellés pour un prélèvement : préfixe PRELEVEMENT', ({ assert }) => {
    const rule = labelsRule('2', {
      cleanName: 'Free Mobile',
      keyword: 'FREE MOBILE',
      rawDescription: 'PRELEVEMENT FREE MOBILE',
      applyOn,
    })
    assert.equal(rule.triggers[0].value, 'PRELEVEMENT')
  })

  test('sans libellé source (tri) : préfixe carte par défaut', ({ assert }) => {
    const rule = labelsRule('2', { cleanName: 'Lidl', keyword: 'LIDL', applyOn })
    assert.equal(rule.triggers[0].value, 'PAIEMENT PAR CARTE')
  })

  test('règle Budgets : description_is + set_budget par nom', ({ assert }) => {
    const rule = budgetRule('3', 'Carrefour City', 'Courses')
    assert.equal(rule.title, 'Carrefour City → Courses')
    assert.deepEqual(
      rule.triggers.map((t) => [t.type, t.value]),
      [['description_is', 'Carrefour City']]
    )
    assert.deepEqual(
      rule.actions.map((a) => [a.type, a.value]),
      [['set_budget', 'Courses']]
    )
    assert.isTrue(rule.stop_processing)
  })

  test('titre limité à 100 caractères', ({ assert }) => {
    const rule = labelsRule('2', { cleanName: 'X'.repeat(60), keyword: 'Y'.repeat(60), applyOn })
    assert.isAtMost(rule.title.length, 100)
  })
})

test.group('rules / RuleCreator', (group) => {
  let firefly: FakeFirefly

  group.each.setup(() => {
    firefly = new FakeFirefly()
    app.container.swap(FireflyClient, () => firefly as unknown as FireflyClient)
    app.container.swap(
      FireflyCatalog,
      () => new FakeCatalog({ Libellés: '2', Budgets: '3' }) as unknown as FireflyCatalog
    )
    return () => {
      app.container.restore(FireflyClient)
      app.container.restore(FireflyCatalog)
    }
  })

  test('crée les deux règles puis les applique dans l’ordre', async ({ assert }) => {
    const creator = await app.container.make(RuleCreator)
    const result = await creator.create({
      cleanName: 'Carrefour City',
      keyword: 'CARREFOUR CITY',
      budgetName: 'Courses',
      rawDescription: 'PAIEMENT PAR CARTE X3531 CARREFOUR CITY 02/11',
      applyOn,
    })
    assert.deepEqual(
      firefly.created.map((r) => r.rule_group_id),
      ['2', '3']
    )
    assert.deepEqual(firefly.triggered, [
      { id: result.labelsRuleId, ...applyOn },
      { id: result.budgetsRuleId!, ...applyOn },
    ])
    assert.isTrue(result.labelsCreated)
    assert.isTrue(result.budgetsCreated)
  })

  test('sans budget : seule la règle de renommage', async ({ assert }) => {
    const creator = await app.container.make(RuleCreator)
    const result = await creator.create({ cleanName: 'Lidl', keyword: 'LIDL', applyOn })
    assert.lengthOf(firefly.created, 1)
    assert.isNull(result.budgetsRuleId)
    assert.lengthOf(firefly.triggered, 1)
  })

  test('double soumission : la règle existante est réutilisée', async ({ assert }) => {
    const existing = labelsRule('2', { cleanName: 'Lidl', keyword: 'LIDL', applyOn })
    firefly.existing['2'] = [{ type: 'rules', id: '42', attributes: existing }]
    const creator = await app.container.make(RuleCreator)
    const result = await creator.create({ cleanName: 'Lidl', keyword: 'LIDL', applyOn })
    assert.lengthOf(firefly.created, 0)
    assert.equal(result.labelsRuleId, '42')
    assert.isFalse(result.labelsCreated)
    assert.deepEqual(
      firefly.triggered.map((t) => t.id),
      ['42']
    )
  })

  test('groupe absent : erreur métier explicite', async ({ assert }) => {
    app.container.swap(FireflyCatalog, () => new FakeCatalog({}) as unknown as FireflyCatalog)
    const creator = await app.container.make(RuleCreator)
    await assert.rejects(
      () => creator.create({ cleanName: 'Lidl', keyword: 'LIDL', applyOn }),
      MissingRuleGroupError
    )
  })
})
