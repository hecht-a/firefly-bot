import { inject } from '@adonisjs/core'
import { FireflyClient } from '#services/firefly_client'
import { Notifier } from '#discord/notifier'
import BillAlert, { type BillAlertKind } from '#models/bill_alert'
import { billMissingMessage, billPriceChangedMessage, type BillInfo } from '#embeds/bill_alert'
import { addDays, currentMonth, daysBetween, monthPeriod, previousMonth, today } from '#lib/period'
import type { Bill } from '#types/firefly'
import type { OutgoingMessage } from '#types/messages'
import { translator, type Translator } from '#lib/i18n'
import { buildPriceChangePrompt, explainAnomaly } from '#features/anomalies'
import { AiClient } from '#services/ai/ai_client'

/** Délai de grâce avant de signaler un abonnement non payé. */
export const MISSING_GRACE_DAYS = 3
/**
 * Un paiement compte pour une date attendue s'il tombe à ±7 jours de cette
 * date : les prélèvements arrivent souvent un peu avant ou après l'échéance.
 */
export const MATCH_TOLERANCE_DAYS = 7
/** Fenêtre de contrôle des prix (paiements récents seulement). */
export const PRICE_WINDOW_DAYS = 7

/** `paid_dates` de Firefly 6.6 (le montant payé y figure). */
interface PaidDate {
  transaction_group_id: string
  transaction_journal_id: string
  date: string
  amount?: string
}

type BillWithPayments = Omit<Bill, 'paid_dates'> & { paid_dates?: PaidDate[] }

/**
 * Dates attendues (AAAA-MM-JJ) depuis `since`, non couvertes par un paiement
 * à ±tolérance, et en retard d'au moins `MISSING_GRACE_DAYS` jours.
 *
 * `since` couvre le mois précédent : une échéance du 30 n'est en retard que
 * le 2 du mois suivant, elle doit encore être visible à ce moment-là.
 */
export function missingPayDates(
  payDates: string[],
  paidDates: string[],
  todayDate: string,
  since: string
): string[] {
  const paid = paidDates.map((d) => d.slice(0, 10))
  return payDates
    .map((d) => d.slice(0, 10))
    .filter((d) => d >= since)
    .filter((d) => daysBetween(d, todayDate) >= MISSING_GRACE_DAYS)
    .filter((d) => !paid.some((p) => Math.abs(daysBetween(d, p)) <= MATCH_TOLERANCE_DAYS))
}

/**
 * Vrai si un montant payé sort de la fourchette de l'abonnement.
 */
export function isOutOfRange(amount: number, min: number, max: number): boolean {
  const cents = (value: number) => Math.round(Math.abs(value) * 100)
  return cents(amount) < cents(min) || cents(amount) > cents(max)
}

/**
 * F3 — alertes d'abonnements : prix changé, paiement manquant.
 */
@inject()
export default class BillAlerts {
  constructor(
    private readonly firefly: FireflyClient,
    private readonly notifier: Notifier,
    private readonly ai: AiClient
  ) {}

  /** Renvoie le nombre d'alertes postées. */
  async run(): Promise<number> {
    const todayDate = today()
    const month = currentMonth()
    // Échéances du mois précédent et du mois en cours (une échéance de fin de
    // mois devient « en retard » le mois suivant). La clé unique
    // (abonnement, missing, date) évite toute alerte en double.
    const since = monthPeriod(previousMonth(month)).start
    const bills = await this.firefly.listBills({
      start: addDays(since, -MATCH_TOLERANCE_DAYS),
      end: monthPeriod(month).end,
    })

    const tr = await translator()
    let sent = 0
    for (const resource of bills) {
      const bill = resource.attributes as BillWithPayments
      if (!bill.active) continue
      const info: BillInfo = {
        id: resource.id,
        name: bill.name,
        amountMin: Math.abs(Number.parseFloat(bill.amount_min)),
        amountMax: Math.abs(Number.parseFloat(bill.amount_max)),
      }
      const paidDates = bill.paid_dates ?? []

      sent += await this.checkPrices(info, paidDates, todayDate, tr)

      for (const date of missingPayDates(
        bill.pay_dates ?? [],
        paidDates.map((p) => p.date),
        todayDate,
        since
      )) {
        const message = billMissingMessage(info, date, daysBetween(date, todayDate), tr)
        if (await this.sendOnce(info.id, 'missing', date, () => message)) sent++
      }
    }
    return sent
  }

  private async checkPrices(
    bill: BillInfo,
    paidDates: PaidDate[],
    todayDate: string,
    tr: Translator
  ): Promise<number> {
    const since = addDays(todayDate, -PRICE_WINDOW_DAYS)
    let payments = paidDates
      .filter((p) => p.date.slice(0, 10) >= since)
      .map((p) => ({
        journalId: String(p.transaction_journal_id),
        groupId: String(p.transaction_group_id),
        date: p.date,
        amount: p.amount === undefined ? null : Math.abs(Number.parseFloat(p.amount)),
      }))

    // Montant absent de paid_dates (version de Firefly) : relire les transactions liées.
    if (payments.some((p) => p.amount === null)) {
      const transactions = await this.firefly.listBillTransactions(bill.id, {
        start: since,
        end: todayDate,
      })
      payments = transactions.map((t) => ({
        journalId: t.transaction_journal_id,
        groupId: t.group_id,
        date: t.date,
        amount: Math.abs(Number.parseFloat(t.amount)),
      }))
    }

    let sent = 0
    for (const payment of payments) {
      if (payment.amount === null || !isOutOfRange(payment.amount, bill.amountMin, bill.amountMax))
        continue
      const paid = { ...payment, amount: payment.amount }
      // Explication IA (U3) demandée seulement pour une alerte nouvelle ; jamais bloquante.
      const build = async () =>
        billPriceChangedMessage(bill, paid, tr, await this.explainPrice(bill, paid, tr))
      if (await this.sendOnce(bill.id, 'price_changed', payment.journalId, build)) sent++
    }
    return sent
  }

  /**
   * Explication courte de l'IA (usage `anomalies`), `null` sans IA ou en cas d'erreur.
   */
  private explainPrice(
    bill: BillInfo,
    payment: { amount: number; date: string },
    tr: Translator
  ): Promise<string | null> {
    return explainAnomaly(
      this.ai,
      buildPriceChangePrompt({
        billName: bill.name,
        amountMin: bill.amountMin,
        amountMax: bill.amountMax,
        paid: payment.amount,
        date: payment.date,
        locale: tr.locale,
        currency: tr.currency,
      })
    )
  }

  /**
   * Enregistre, construit le message puis envoie ; libère l'enregistrement
   * si l'envoi échoue.
   */
  private async sendOnce(
    billId: string,
    kind: BillAlertKind,
    reference: string,
    build: () => OutgoingMessage | Promise<OutgoingMessage>
  ): Promise<boolean> {
    if (!(await BillAlert.record(billId, kind, reference))) return false
    try {
      await this.notifier.send(await build())
      return true
    } catch (error) {
      await BillAlert.query()
        .where('bill_id', billId)
        .where('kind', kind)
        .where('reference', reference)
        .delete()
      throw error
    }
  }
}
