/**
 * Tarifs Claude en dollars par million de tokens (= micro-dollars par token).
 * Source : tarifs publics Anthropic, novembre 2026. Les écritures en cache
 * (5 min) coûtent 1,25 × l'entrée, les lectures 10 % ou moins.
 */
interface ModelPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

const PRICES: Record<string, ModelPrice> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
}

/** Modèle inconnu (ex. repli serveur sur un autre modèle) : tarif prudent, au-dessus d'Opus 5.5. */
const UNKNOWN: ModelPrice = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

/**
 * Coût estimé en micro-dollars (entier).
 */
export function costMicroUsd(model: string, usage: TokenUsage): number {
  const price = PRICES[model] ?? UNKNOWN
  return Math.round(
    usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.cacheRead +
      usage.cacheWriteTokens * price.cacheWrite
  )
}
