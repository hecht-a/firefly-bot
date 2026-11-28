import { defineConfig, store, drivers } from '@adonisjs/cache'

/**
 * Cache mémoire (par process) des listes Firefly peu changeantes :
 * budgets, comptes, abonnements. TTL de 10 min fixé à l'appel.
 */
const cacheConfig = defineConfig({
  default: 'memory',
  stores: {
    memory: store().useL1Layer(drivers.memory({ maxItems: 1000 })),
  },
})

export default cacheConfig

declare module '@adonisjs/cache/types' {
  interface CacheStores extends InferStores<typeof cacheConfig> {}
}
