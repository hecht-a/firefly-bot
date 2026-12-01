import { transactionUrl } from '#config/bot'
import { clip } from '#lib/format'
import type { Translator } from '#lib/i18n'
import type { Anomaly } from '#features/anomalies'
import type { Transaction } from '#types/firefly'
import { Colors, type OutgoingMessage } from '#types/messages'

const amountOf = (t: Transaction) => Math.abs(Number.parseFloat(t.amount) || 0)

/**
 * Constat local chiffré (toujours présent, même sans IA).
 */
export function anomalyFinding(
  anomaly: Anomaly,
  transaction: Transaction,
  merchant: string,
  tr: Translator
): string {
  switch (anomaly.kind) {
    case 'duplicate':
      return tr.t('ai.anomalies.findings.duplicate', {
        merchant,
        amount: tr.money(amountOf(anomaly.other)),
        date: tr.date(anomaly.other.date),
      })
    case 'unusualAmount':
      return tr.t('ai.anomalies.findings.unusualAmount', {
        merchant,
        ratio: tr.i18n.formatNumber(anomaly.ratio, { maximumFractionDigits: 1 }),
        median: tr.money(anomaly.median),
        count: anomaly.count,
      })
    case 'newMerchant':
      return tr.t('ai.anomalies.findings.newMerchant', {
        merchant,
        amount: tr.money(amountOf(transaction)),
        threshold: tr.money(anomaly.threshold),
      })
  }
}

/**
 * U3 — alerte « Dépense inhabituelle » : constat, explication IA facultative,
 * lien vers la transaction dans Firefly.
 */
export function anomalyMessage(
  transaction: Transaction,
  anomaly: Anomaly,
  merchant: string,
  explanation: string | null,
  tr: Translator
): OutgoingMessage {
  const amount = tr.money(amountOf(transaction))
  return {
    channel: 'finances',
    embeds: [
      {
        title: clip(tr.t('ai.anomalies.title', { amount, merchant }), 256),
        url: transactionUrl(transaction.group_id),
        description: anomalyFinding(anomaly, transaction, merchant, tr),
        color: Colors.warning,
        fields: [
          { name: tr.t('alerts.fields.date'), value: tr.date(transaction.date), inline: true },
          {
            name: tr.t('alerts.fields.budget'),
            value: transaction.budget_name || tr.t('alerts.fields.noBudget'),
            inline: true,
          },
          { name: tr.t('alerts.fields.description'), value: clip(transaction.description, 1024) },
          ...(explanation ? [{ name: tr.t('ai.anomalies.explanation'), value: explanation }] : []),
        ],
        footer: tr.t('ai.anomalies.footer'),
        timestamp: transaction.date,
      },
    ],
    components: [
      [
        {
          kind: 'link',
          url: transactionUrl(transaction.group_id),
          label: tr.t('alerts.buttons.view'),
          emoji: '🔗',
        },
      ],
    ],
  }
}
