import { inject } from '@adonisjs/core'
import cache from '@adonisjs/cache/services/main'
import { FireflyClient } from '#services/firefly_client'

const TTL = '10m'
const TAG = 'firefly-catalog'

export interface NamedRef {
  id: string
  name: string
}

/**
 * Listes Firefly peu changeantes, en cache 10 min : budgets actifs, comptes,
 * groupes de règles. La liste déroulante des budgets suit donc Firefly sans
 * changer le code (au pire 10 min de décalage, ou `invalidate()`).
 */
@inject()
export class FireflyCatalog {
  constructor(private readonly firefly: FireflyClient) {}

  async activeBudgets(): Promise<NamedRef[]> {
    return cache.getOrSet({
      key: 'firefly:budgets',
      ttl: TTL,
      tags: [TAG],
      factory: async () => {
        const budgets = await this.firefly.listBudgets()
        return budgets
          .filter((b) => b.attributes.active)
          .sort((a, b) => (a.attributes.order ?? 0) - (b.attributes.order ?? 0))
          .map((b) => ({ id: b.id, name: b.attributes.name }))
      },
    })
  }

  /**
   * Budgets déjà en cache, sans appel réseau (`null` si le cache est vide).
   * Pour les réponses qui doivent partir en moins de 3 s (ouverture d'un modal).
   */
  async cachedBudgets(): Promise<NamedRef[] | null> {
    return (await cache.get<NamedRef[]>({ key: 'firefly:budgets' })) ?? null
  }

  async budget(id: string): Promise<NamedRef | null> {
    const budgets = await this.activeBudgets()
    return budgets.find((b) => b.id === id) ?? null
  }

  async budgetByName(name: string): Promise<NamedRef | null> {
    const wanted = name.trim().toLowerCase()
    const budgets = await this.activeBudgets()
    return budgets.find((b) => b.name.toLowerCase() === wanted) ?? null
  }

  async assetAccounts(): Promise<NamedRef[]> {
    return cache.getOrSet({
      key: 'firefly:asset-accounts',
      ttl: TTL,
      tags: [TAG],
      factory: async () => {
        const accounts = await this.firefly.listAccounts('asset')
        return accounts.map((a) => ({ id: a.id, name: a.attributes.name }))
      },
    })
  }

  /** Comptes de dépense (commerçants). */
  async expenseAccounts(): Promise<NamedRef[]> {
    return this.accounts('expense')
  }

  /** Comptes de revenus (sources). */
  async revenueAccounts(): Promise<NamedRef[]> {
    return this.accounts('revenue')
  }

  /** Abonnements (bills), actifs ou non. */
  async bills(): Promise<NamedRef[]> {
    return cache.getOrSet({
      key: 'firefly:bills',
      ttl: TTL,
      tags: [TAG],
      factory: async () => {
        const bills = await this.firefly.listBills()
        return bills.map((b) => ({ id: b.id, name: b.attributes.name }))
      },
    })
  }

  private async accounts(type: 'expense' | 'revenue'): Promise<NamedRef[]> {
    return cache.getOrSet({
      key: `firefly:${type}-accounts`,
      ttl: TTL,
      tags: [TAG],
      factory: async () => {
        const accounts = await this.firefly.listAccounts(type)
        return accounts.map((a) => ({ id: a.id, name: a.attributes.name }))
      },
    })
  }

  async ruleGroupId(title: string): Promise<string | null> {
    const groups = await cache.getOrSet({
      key: 'firefly:rule-groups',
      ttl: TTL,
      tags: [TAG],
      factory: async () => {
        const list = await this.firefly.listRuleGroups()
        return list.map((g) => ({ id: g.id, name: g.attributes.title }))
      },
    })
    return groups.find((g) => g.name === title)?.id ?? null
  }

  /**
   * Toutes les catégories Firefly (cache 10 min).
   */
  async categories(): Promise<NamedRef[]> {
    return cache.getOrSet({
      key: 'firefly:categories',
      ttl: TTL,
      tags: [TAG],
      factory: async () => {
        const categories = await this.firefly.listCategories()
        return categories.map((c) => ({ id: c.id, name: c.attributes.name }))
      },
    })
  }

  async category(id: string): Promise<NamedRef | null> {
    return (await this.categories()).find((c) => c.id === id) ?? null
  }

  async categoryByName(name: string): Promise<NamedRef | null> {
    const wanted = name.trim().toLowerCase()
    return (await this.categories()).find((c) => c.name.toLowerCase() === wanted) ?? null
  }

  async invalidate(): Promise<void> {
    await cache.deleteByTag({ tags: [TAG] })
  }
}
