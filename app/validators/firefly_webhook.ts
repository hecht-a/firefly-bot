import vine from '@vinejs/vine'

/**
 * Payload d'un webhook Firefly III (`response: TRANSACTIONS`).
 * `content` est le groupe de transactions, non enveloppé dans `data`.
 * Seuls les champs exploités sont validés ; les autres sont ignorés.
 */
export const fireflyWebhookValidator = vine.create(
  vine.object({
    trigger: vine.string(),
    response: vine.string().optional(),
    content: vine.object({
      transactions: vine.array(
        vine.object({
          // Chaîne dans Firefly 6.6, nombre dans certaines versions.
          transaction_journal_id: vine.any(),
          type: vine.string(),
        })
      ),
    }),
  })
)
