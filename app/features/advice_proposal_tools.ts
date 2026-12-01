import { inject } from '@adonisjs/core'
import logger from '@adonisjs/core/services/logger'
import type Anthropic from '@anthropic-ai/sdk'
import type { ToolOutput } from '#features/advice_tools'
import Proposals, { type ProposalDecisionReport } from '#features/proposals/proposals'
import { proposalType, type ProposalKind } from '#features/proposals/registry'
import { ProposalInvalidError, type ProposalContext } from '#features/proposals/types'
import { redact } from '#services/ai/redact'
import type { Translator } from '#lib/i18n'

/*
 * Outils de PROPOSITION de `/advice` (actions IA A1, A3 à A7). Aucun n'écrit
 * dans Firefly : chacun crée une proposition (carte avec ✅ / ❌ postée dans
 * le fil), que seul un humain autorisé peut appliquer. Les entrées sont
 * validées par le type de proposition (`ProposalInvalidError` → résultat en
 * erreur, que l'IA peut reformuler).
 */

const CONFIRM =
  'This only creates a PROPOSAL card in the thread: nothing is changed in Firefly until the user clicks ✅ Apply on it. Only call it when the user asked for this change or explicitly agreed to it, once per action.'

const DATE_SCHEMA = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } as const

/** Définitions envoyées à l'API, à la suite des outils de lecture (ordre figé). */
export const PROPOSAL_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'propose_rule',
    description: `Propose a Firefly rule for a merchant: renames matching bank transactions to a clean merchant name, and sets a budget and/or a category, then applies it to the last 12 months. The bot shows how many withdrawals of the last 12 months contain the keyword (refused above 200: keyword too broad) and refuses a keyword already used by a rule. ${CONFIRM}`,
    input_schema: {
      type: 'object',
      properties: {
        merchant_name: {
          type: 'string',
          description: 'Clean merchant name given to the transactions, e.g. "Picard".',
        },
        keyword: {
          type: 'string',
          description:
            'Text searched (case-insensitive) in the raw bank description, at least 3 characters, e.g. "PICARD". Take it from the transaction descriptions.',
        },
        budget: { type: 'string', description: 'Exact name of an existing budget (optional).' },
        category: {
          type: 'string',
          description: 'Exact name of an existing category (optional).',
        },
      },
      required: ['merchant_name', 'keyword'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_bulk_classification',
    description: `Propose to set the budget and/or category of existing expenses (withdrawals) matching criteria. The bot resolves the list itself (at most 50 transactions, period of at most 366 days), skips those already classified as requested, and shows each one with its current and new classification. ${CONFIRM}`,
    input_schema: {
      type: 'object',
      properties: {
        start: { ...DATE_SCHEMA, description: 'First day, YYYY-MM-DD.' },
        end: { ...DATE_SCHEMA, description: 'Last day, YYYY-MM-DD.' },
        merchant: {
          type: 'string',
          description:
            'Merchant name or keyword, matched against the merchant and the description.',
        },
        budget_filter: {
          type: 'string',
          description: 'Only transactions currently in this budget (exact name).',
        },
        category_filter: {
          type: 'string',
          description: 'Only transactions currently in this category (exact name).',
        },
        only_unclassified: {
          type: 'boolean',
          description:
            'Only transactions without a budget (when set_budget is given) and without a category (when set_category is given).',
        },
        set_budget: {
          type: 'string',
          description: 'New budget, exact name of an existing budget.',
        },
        set_category: {
          type: 'string',
          description: 'New category, exact name of an existing category.',
        },
      },
      required: ['start', 'end'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_budget',
    description: `Propose to create a new budget (refused if a budget with the same name exists), with an optional limit for the current month (0.01 to 100,000). ${CONFIRM}`,
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Budget name, 1 to 100 characters.' },
        monthly_limit: { type: 'number', description: 'Limit for the current month (optional).' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_budget_limit',
    description: `Propose to set the limit of an existing budget for the current or the next month (0.01 to 100,000): the existing limit of that month is updated, or created. ${CONFIRM}`,
    input_schema: {
      type: 'object',
      properties: {
        budget: { type: 'string', description: 'Exact name of an existing budget.' },
        amount: { type: 'number', description: 'New limit.' },
        month: {
          type: 'string',
          pattern: '^\\d{4}-(0[1-9]|1[0-2])$',
          description: 'YYYY-MM, current month (default) or next month only.',
        },
      },
      required: ['budget', 'amount'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_category',
    description: `Propose to create a new expense category in the bot's categories (refused if it already exists). ${CONFIRM}`,
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Category name, 1 to 100 characters.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_piggy_bank',
    description: `Propose to create a piggy bank (savings target) on one of the savings accounts configured in the bot (the first one by default), starting at 0. Refused if a piggy bank with the same name exists. ${CONFIRM}`,
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Piggy bank name, 1 to 100 characters.' },
        target_amount: { type: 'number', description: 'Target amount, 0.01 to 100,000.' },
        target_date: {
          ...DATE_SCHEMA,
          description: 'Target date YYYY-MM-DD, in the future, at most 10 years ahead (optional).',
        },
        account: {
          type: 'string',
          description: 'Savings account name (optional, default: the first configured one).',
        },
      },
      required: ['name', 'target_amount'],
      additionalProperties: false,
    },
  },
]

/** Outil de proposition → type de proposition (`ai_proposals.kind`). */
export const PROPOSAL_TOOL_KINDS: Record<string, ProposalKind> = {
  propose_rule: 'rule',
  propose_bulk_classification: 'bulk',
  propose_budget: 'budget',
  propose_budget_limit: 'budget_limit',
  propose_category: 'category',
  propose_piggy_bank: 'piggy_bank',
}

export function isProposalTool(name: string): boolean {
  return Object.hasOwn(PROPOSAL_TOOL_KINDS, name)
}

/**
 * Bloc ajouté en tête du message de l'utilisateur : décisions prises sur les
 * propositions du fil depuis le tour précédent. Vide s'il n'y en a pas.
 */
export function proposalUpdatesBlock(reports: ProposalDecisionReport[]): string {
  if (!reports.length) return ''
  const lines = reports.map((r) =>
    JSON.stringify({
      id: r.id,
      type: r.kind,
      status: r.status,
      proposal: redact(r.summary),
      ...(r.result?.summary ? { result: redact(r.result.summary) } : {}),
      ...(r.result?.error ? { error: redact(r.result.error) } : {}),
    })
  )
  return `<proposal_updates>\n${lines.join('\n')}\n</proposal_updates>`
}

@inject()
export default class AdviceProposalTools {
  constructor(private readonly proposals: Proposals) {}

  /**
   * Publie une proposition dans le fil. N'échoue jamais : proposition refusée
   * par le bot ou erreur technique → résultat en erreur.
   */
  async run(
    name: string,
    input: unknown,
    tr: Translator,
    ctx: ProposalContext | null
  ): Promise<ToolOutput> {
    const kind = PROPOSAL_TOOL_KINDS[name]
    if (!kind) return { content: `invalid input: unknown tool ${name}`, isError: true }
    if (!ctx) {
      return { content: 'proposals are not available in this conversation', isError: true }
    }
    try {
      const card = await this.proposals.publish(kind, input, ctx)
      const summary = (await proposalType(kind)).summary(card.proposal.payload, tr)
      return {
        content: JSON.stringify({
          proposal_id: card.proposal.id,
          status: 'pending',
          summary: redact(summary),
        }),
        isError: false,
      }
    } catch (error) {
      if (error instanceof ProposalInvalidError) {
        return {
          content: `proposal rejected: ${redact(tr.t(error.key, error.params))}`,
          isError: true,
        }
      }
      logger.warn({ err: error, tool: name }, 'proposition /advice non publiée')
      return {
        content: 'could not create the proposal (data source unavailable), try again later',
        isError: true,
      }
    }
  }
}
