import app from '@adonisjs/core/services/app'
import BudgetLimitProposal from '#features/proposals/budget_limit_proposal'
import BudgetProposal from '#features/proposals/budget_proposal'
import BulkProposal from '#features/proposals/bulk_proposal'
import CategoryProposal from '#features/proposals/category_proposal'
import PiggyBankProposal from '#features/proposals/piggy_bank_proposal'
import RuleProposal from '#features/proposals/rule_proposal'
import TransactionProposal from '#features/proposals/transaction_proposal'
import type { ProposalType } from '#features/proposals/types'

/**
 * Types de proposition connus, par `kind` (colonne `ai_proposals.kind`).
 *
 * Ajouter un type (règle A1, lot A3, budget…) = une classe qui implémente
 * `ProposalType` + une ligne ici, sans migration. Les classes sont résolues
 * par le conteneur à l'exécution (injection de FireflyClient, etc.).
 */
const TYPES = {
  transaction: TransactionProposal,
  rule: RuleProposal,
  bulk: BulkProposal,
  budget: BudgetProposal,
  budget_limit: BudgetLimitProposal,
  category: CategoryProposal,
  piggy_bank: PiggyBankProposal,
}

export type ProposalKind = keyof typeof TYPES

/**
 * Type inconnu (ligne d'une version plus récente, ou faute de frappe).
 */
export class UnknownProposalKindError extends Error {
  constructor(readonly kind: string) {
    super(`type de proposition inconnu : ${kind}`)
    this.name = 'UnknownProposalKindError'
  }
}

export function isProposalKind(kind: string): kind is ProposalKind {
  return Object.hasOwn(TYPES, kind)
}

export async function proposalType(kind: string): Promise<ProposalType<unknown>> {
  if (!isProposalKind(kind)) throw new UnknownProposalKindError(kind)
  return (await app.container.make(TYPES[kind])) as unknown as ProposalType<unknown>
}
