import { createHmac, timingSafeEqual } from 'node:crypto'

/**
 * Signature des webhooks Firefly III (en-tête `Signature`) :
 * `t=<timestamp>,v1=<hmac>` avec hmac = HMAC-SHA3-256(secret, `<timestamp>.<body>`).
 */
export function parseSignatureHeader(header: string): { timestamp: string; v1: string } | null {
  const parts = Object.fromEntries(
    header.split(',').map((part) => {
      const [key, ...rest] = part.trim().split('=')
      return [key, rest.join('=')]
    })
  )
  if (!parts.t || !parts.v1) return null
  return { timestamp: parts.t, v1: parts.v1 }
}

export function computeSignature(secret: string, timestamp: string, rawBody: string): string {
  return createHmac('sha3-256', secret).update(`${timestamp}.${rawBody}`).digest('hex')
}

export function verifySignature(
  header: string | undefined,
  secret: string,
  rawBody: string
): boolean {
  if (!header) return false
  const parsed = parseSignatureHeader(header)
  if (!parsed) return false
  const expected = Buffer.from(computeSignature(secret, parsed.timestamp, rawBody), 'hex')
  const received = Buffer.from(parsed.v1, 'hex')
  return expected.length === received.length && timingSafeEqual(expected, received)
}

/**
 * En-tête signé, pour les tests.
 */
export function signatureHeader(
  secret: string,
  rawBody: string,
  timestamp = String(Math.floor(Date.now() / 1000))
) {
  return `t=${timestamp},v1=${computeSignature(secret, timestamp, rawBody)}`
}
