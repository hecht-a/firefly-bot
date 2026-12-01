import type { Translator } from '#lib/i18n'
import { searchUrl, transactionUrl } from '#config/bot'
import { Colors, type OutgoingMessage } from '#types/messages'

export interface BillInfo {
  id: string
  name: string
  amountMin: number
  amountMax: number
}

function expectedRange(bill: BillInfo, tr: Translator): string {
  return bill.amountMin === bill.amountMax
    ? tr.money(bill.amountMin)
    : `${tr.money(bill.amountMin)} – ${tr.money(bill.amountMax)}`
}

/**
 * F3 — paiement d'un abonnement hors de sa fourchette de montant.
 */
export function billPriceChangedMessage(
  bill: BillInfo,
  payment: { amount: number; date: string; groupId: string },
  tr: Translator,
  explanation: string | null = null
): OutgoingMessage {
  const higher = payment.amount > bill.amountMax
  return {
    channel: 'finances',
    embeds: [
      {
        title: tr.t('bills.priceChanged.title', { icon: higher ? '📈' : '📉', name: bill.name }),
        url: transactionUrl(payment.groupId),
        color: Colors.warning,
        fields: [
          {
            name: tr.t('bills.priceChanged.paid'),
            value: `**${tr.money(payment.amount)}**`,
            inline: true,
          },
          {
            name: tr.t('bills.priceChanged.expected'),
            value: expectedRange(bill, tr),
            inline: true,
          },
          { name: tr.t('bills.priceChanged.date'), value: tr.date(payment.date), inline: true },
          ...(explanation ? [{ name: tr.t('ai.anomalies.explanation'), value: explanation }] : []),
        ],
        footer: tr.t('bills.priceChanged.footer'),
        timestamp: new Date().toISOString(),
      },
    ],
  }
}

/**
 * F3 — abonnement attendu mais non payé.
 */
export function billMissingMessage(
  bill: BillInfo,
  expectedDate: string,
  daysLate: number,
  tr: Translator
): OutgoingMessage {
  return {
    channel: 'finances',
    embeds: [
      {
        title: tr.t('bills.missing.title', { name: bill.name }),
        description: tr.t('bills.missing.description', {
          date: tr.date(expectedDate),
          days: daysLate,
        }),
        url: searchUrl(`bill_is:"${bill.name}"`),
        color: Colors.warning,
        fields: [
          {
            name: tr.t('bills.missing.expectedAmount'),
            value: expectedRange(bill, tr),
            inline: true,
          },
        ],
        footer: tr.t('bills.missing.footer'),
        timestamp: new Date().toISOString(),
      },
    ],
  }
}
