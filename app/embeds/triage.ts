import { searchUrl } from '#config/bot'
import { clip } from '#lib/format'
import type { Translator } from '#lib/i18n'
import { customId } from '#discord/types'
import { keywordForId } from '#features/rules'
import { Colors, type ActionButton, type ComponentRow, type OutgoingMessage } from '#types/messages'
import type { Transaction } from '#types/firefly'

/** Commerçant carte récurrent sans règle. */
export interface MerchantSuggestion {
  keyword: string
  count: number
  total: number
}

export interface TriageData {
  days: number
  since: string
  noBudget: Transaction[]
  raw: Transaction[]
  unknown: Transaction[]
  suggestions: MerchantSuggestion[]
}

const TOP_NO_BUDGET = 8
const BUTTONS_PER_ROW = 5
/** 4 lignes de boutons commerçants, la 5e est réservée aux liens. */
const MAX_MERCHANT_BUTTONS = 4 * BUTTONS_PER_ROW

const amountOf = (t: Transaction) => Math.abs(Number.parseFloat(t.amount) || 0)

/**
 * Message du tri hebdomadaire (F4), même contenu que `firefly-notify.py triage`.
 */
export function triageMessage(data: TriageData, tr: Translator): OutgoingMessage {
  const { days, since, noBudget, raw, unknown, suggestions } = data

  if (!noBudget.length && !raw.length && !suggestions.length) {
    return {
      channel: 'finances',
      embeds: [
        {
          title: tr.t('triage.clean.title'),
          description: tr.t('triage.clean.description', { days }),
          color: Colors.success,
          timestamp: new Date().toISOString(),
        },
      ],
    }
  }

  // Une transaction sans budget ET brute ne compte qu'une fois.
  const todo = new Set([...noBudget, ...raw].map((t) => t.transaction_journal_id)).size
  const merchants = suggestions.slice(0, MAX_MERCHANT_BUTTONS)

  const lines = [
    tr.t('triage.summary.intro', { days }),
    tr.t('triage.summary.noBudget', { count: noBudget.length }),
    tr.t('triage.summary.raw', { count: raw.length }),
    tr.t('triage.summary.unknown', { count: unknown.length }),
  ]
  if (noBudget.length) {
    lines.push('', tr.t('triage.noBudgetTitle'))
    for (const t of [...noBudget]
      .sort((a, b) => amountOf(b) - amountOf(a))
      .slice(0, TOP_NO_BUDGET)) {
      lines.push(`- ${t.date.slice(0, 10)} · ${tr.money(amountOf(t))} · ${clip(t.description, 45)}`)
    }
  }
  if (merchants.length) {
    lines.push('', tr.t('triage.merchantsTitle'))
    for (const m of merchants) lines.push(`- ${m.keyword} ×${m.count} (${tr.money(m.total)})`)
    lines.push(tr.t('triage.merchantsHint'))
  }

  const rows: ComponentRow[] = []
  for (let i = 0; i < merchants.length; i += BUTTONS_PER_ROW) {
    rows.push(
      merchants.slice(i, i + BUTTONS_PER_ROW).map((m): ActionButton => ({
        kind: 'button',
        customId: customId('trule', keywordForId(m.keyword)),
        label: clip(m.keyword, 70),
        emoji: '➕',
        style: 'secondary',
      }))
    )
  }
  const links: ComponentRow = []
  if (noBudget.length) {
    links.push({
      kind: 'link',
      label: tr.t('triage.links.noBudget'),
      url: searchUrl(`has_no_budget:true type:withdrawal date_after:${since}`),
    })
  }
  if (raw.length) {
    links.push({
      kind: 'link',
      label: tr.t('triage.links.raw'),
      url: searchUrl(`description_starts:"PAIEMENT PAR CARTE" date_after:${since}`),
    })
  }
  if (links.length) rows.push(links)

  return {
    channel: 'finances',
    embeds: [
      {
        title: tr.t('triage.title', { count: todo }),
        description: lines.join('\n'),
        color: Colors.warning,
        timestamp: new Date().toISOString(),
      },
    ],
    components: rows,
  }
}
