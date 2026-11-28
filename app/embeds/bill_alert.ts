import { formatDate, formatEuro } from '#lib/format'
import { searchUrl, transactionUrl } from '#config/bot'
import { Colors, type OutgoingMessage } from '#types/messages'

export interface BillInfo {
  id: string
  name: string
  amountMin: number
  amountMax: number
}

function expectedRange(bill: BillInfo): string {
  return bill.amountMin === bill.amountMax
    ? formatEuro(bill.amountMin)
    : `${formatEuro(bill.amountMin)} – ${formatEuro(bill.amountMax)}`
}

/**
 * F3 — paiement d'un abonnement hors de sa fourchette de montant.
 */
export function billPriceChangedMessage(
  bill: BillInfo,
  payment: { amount: number; date: string; groupId: string }
): OutgoingMessage {
  const higher = payment.amount > bill.amountMax
  return {
    channel: 'finances',
    embeds: [
      {
        title: `${higher ? '📈' : '📉'} Prix changé : ${bill.name}`,
        url: transactionUrl(payment.groupId),
        color: Colors.warning,
        fields: [
          { name: 'Payé', value: `**${formatEuro(payment.amount)}**`, inline: true },
          { name: 'Attendu', value: expectedRange(bill), inline: true },
          { name: 'Date', value: formatDate(payment.date), inline: true },
        ],
        footer:
          'Mets à jour le montant de l’abonnement dans Firefly si le nouveau prix est normal.',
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
  daysLate: number
): OutgoingMessage {
  return {
    channel: 'finances',
    embeds: [
      {
        title: `⏰ Abonnement non payé : ${bill.name}`,
        description: `Attendu le **${formatDate(expectedDate)}** (${daysLate} jours de retard), aucun paiement lié trouvé.`,
        url: searchUrl(`bill_is:"${bill.name}"`),
        color: Colors.warning,
        fields: [{ name: 'Montant attendu', value: expectedRange(bill), inline: true }],
        footer: 'Paiement arrivé sans être lié ? Vérifie la règle de l’abonnement dans Firefly.',
        timestamp: new Date().toISOString(),
      },
    ],
  }
}
