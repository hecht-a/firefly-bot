import { inject } from '@adonisjs/core'
import logger from '@adonisjs/core/services/logger'
import { DateTime } from 'luxon'
import AiProposal, { type ProposalResult, type ProposalStatus } from '#models/ai_proposal'
import { Notifier, type SentMessage } from '#discord/notifier'
import { customId, type InteractionUser } from '#discord/types'
import { proposalType } from '#features/proposals/registry'
import {
  ProposalInvalidError,
  type ProposalContext,
  type ProposalPreview,
  type ProposalType,
} from '#features/proposals/types'
import { translator, type Translator } from '#lib/i18n'
import { Colors, type EmbedField, type InteractionResult, type Message } from '#types/messages'

/*
 * Socle des actions IA : « l'IA propose, l'humain valide, le bot exécute ».
 *
 * Cycle de vie d'une ligne `ai_proposals` :
 *   pending ──Appliquer──▶ applied (succès) | failed (revalidation ou exécution en échec)
 *           ──Annuler────▶ cancelled
 *           ──24 h───────▶ expired (tâche planifiée `proposalsExpire`, ou au clic)
 * Le passage de `pending` à un statut final est un UPDATE conditionnel : une
 * seule interaction gagne, même avec des clics simultanés.
 */

/** Durée de validité d'une proposition. */
export const PROPOSAL_TTL_HOURS = 24

/** Préfixe des boutons : `prop:apply:<id>` / `prop:cancel:<id>`. */
export const PROPOSAL_PREFIX = 'prop'

/** Format des colonnes `timestamp` écrites par Lucid (SQLite). */
const SQL_FORMAT = 'yyyy-MM-dd HH:mm:ss'

export function sqlTime(date: DateTime): string {
  return date.toFormat(SQL_FORMAT)
}

const STATUS_COLORS: Record<ProposalStatus, number> = {
  pending: Colors.pending,
  applied: Colors.success,
  failed: Colors.danger,
  cancelled: Colors.neutral,
  expired: Colors.neutral,
}

/** Proposition enregistrée et sa carte, prête à être postée. */
export interface ProposalCard {
  proposal: AiProposal
  message: Message
}

/**
 * Décision prise sur une proposition d'un fil `/advice`, à communiquer à
 * l'IA au tour suivant (voir `takeUnreportedDecisions`).
 */
export interface ProposalDecisionReport {
  id: number
  kind: string
  status: ProposalStatus
  /** Ce qui était proposé (une ligne). */
  summary: string
  result: ProposalResult | null
}

function ephemeral(description: string, color: number = Colors.neutral): InteractionResult {
  return { type: 'reply', ephemeral: true, message: { embeds: [{ description, color }] } }
}

@inject()
export default class Proposals {
  constructor(private readonly notifier: Notifier) {}

  /**
   * Valide l'entrée avec le type de proposition, l'enregistre (expire dans
   * 24 h) et renvoie la carte. Lève `ProposalInvalidError` (message traduit à
   * montrer, ou à renvoyer à l'IA) ou `UnknownProposalKindError`.
   */
  async create(kind: string, input: unknown, ctx: ProposalContext): Promise<ProposalCard> {
    const type = await proposalType(kind)
    const tr = await translator()
    const payload = await type.validate(input, tr)
    const proposal = await AiProposal.create({
      kind,
      payload,
      status: 'pending',
      threadId: ctx.threadId ?? null,
      channelId: ctx.channelId,
      messageId: null,
      createdBy: ctx.userId,
      expiresAt: DateTime.now().plus({ hours: PROPOSAL_TTL_HOURS }),
      decidedBy: null,
      decidedAt: null,
      result: null,
      reported: false,
    })
    return { proposal, message: this.card(proposal, type.preview(payload, tr), tr) }
  }

  /**
   * `create` puis envoi de la carte dans `ctx.channelId` (salon ou fil, via
   * l'API REST) ; l'identifiant du message est enregistré pour l'expiration.
   */
  async publish(kind: string, input: unknown, ctx: ProposalContext): Promise<ProposalCard> {
    const card = await this.create(kind, input, ctx)
    const sent = await this.notifier.sendToChannel(ctx.channelId, card.message)
    await this.attachMessage(card.proposal.id, sent)
    card.proposal.channelId = sent.channelId
    card.proposal.messageId = sent.messageId
    return card
  }

  /** Message Discord de la carte (une fois posté) ; sans effet s'il est déjà connu. */
  async attachMessage(id: number, ref: SentMessage): Promise<void> {
    await AiProposal.query()
      .where('id', id)
      .whereNull('message_id')
      .update({ channel_id: ref.channelId, message_id: ref.messageId })
  }

  /**
   * Bouton ✅ Appliquer : verrou, revalidation, exécution par le bot, carte
   * éditée et journal dans `#firefly-logs`. Un échec n'est jamais réessayé.
   */
  async apply(
    id: number,
    user: InteractionUser,
    origin: SentMessage | null = null
  ): Promise<InteractionResult> {
    const tr = await translator()
    const proposal = await AiProposal.find(id)
    if (!proposal) return ephemeral(tr.t('proposals.errors.notFound'), Colors.warning)
    if (origin) await this.attachMessage(id, origin)
    if (!(await this.claim(id, 'applied', user.id))) return this.refused(proposal, tr)
    await proposal.refresh()

    let type: ProposalType<unknown> | null = null
    try {
      type = await proposalType(proposal.kind)
      const payload = type.revalidate
        ? await type.revalidate(proposal.payload, tr)
        : await type.validate(proposal.payload, tr)
      const outcome = await type.apply(payload, tr)
      proposal.result = {
        title: outcome.title,
        summary: outcome.summary,
        url: outcome.url,
        fields: outcome.fields,
        data: outcome.data,
      }
    } catch (error) {
      proposal.status = 'failed'
      proposal.result = { error: this.errorText(error, proposal, tr) }
    }
    await proposal.save()
    const preview = type ? this.previewOf(type, proposal, tr) : null
    await this.log(proposal, user, tr)
    return { type: 'update', message: this.card(proposal, preview, tr) }
  }

  /** Bouton ❌ Annuler : rien n'est fait dans Firefly, rien n'est journalisé. */
  async cancel(
    id: number,
    user: InteractionUser,
    origin: SentMessage | null = null
  ): Promise<InteractionResult> {
    const tr = await translator()
    const proposal = await AiProposal.find(id)
    if (!proposal) return ephemeral(tr.t('proposals.errors.notFound'), Colors.warning)
    if (origin) await this.attachMessage(id, origin)
    if (!(await this.claim(id, 'cancelled', user.id))) return this.refused(proposal, tr)
    await proposal.refresh()
    return { type: 'update', message: await this.render(proposal, tr) }
  }

  /**
   * Tâche planifiée : propositions en attente depuis plus de 24 h → `expired`,
   * boutons retirés si le message est connu (erreur Discord → avertissement).
   */
  async expirePending(now: DateTime = DateTime.now()): Promise<number> {
    const rows = await AiProposal.query()
      .where('status', 'pending')
      .where('expires_at', '<=', sqlTime(now))
    let expired = 0
    for (const proposal of rows) {
      if (!(await this.markExpired(proposal.id, now))) continue
      expired++
      if (!proposal.messageId) continue
      await proposal.refresh()
      try {
        await this.notifier.edit(
          { channelId: proposal.channelId, messageId: proposal.messageId! },
          await this.render(proposal)
        )
      } catch (error) {
        logger.warn(
          { err: error, proposalId: proposal.id },
          'carte de proposition expirée non éditée'
        )
      }
    }
    return expired
  }

  /**
   * Décisions du fil `/advice` pas encore communiquées à l'IA (appliquée,
   * échouée, annulée ou expirée), marquées comme communiquées. À appeler au
   * début d'un tour de conversation pour ajouter au message de l'utilisateur
   * un bloc du type « <proposal_updates> … » : l'IA tient alors compte du
   * résultat. Les propositions encore en attente ne sont pas renvoyées.
   */
  async takeUnreportedDecisions(threadId: string): Promise<ProposalDecisionReport[]> {
    const rows = await AiProposal.query()
      .where('thread_id', threadId)
      .whereNot('status', 'pending')
      .where('reported', false)
      .orderBy('decided_at')
      .orderBy('id')
    if (!rows.length) return []
    await AiProposal.query()
      .whereIn(
        'id',
        rows.map((r) => r.id)
      )
      .update({ reported: true })
    const tr = await translator()
    const reports: ProposalDecisionReport[] = []
    for (const row of rows) {
      reports.push({
        id: row.id,
        kind: row.kind,
        status: row.status,
        summary: await this.summaryOf(row, tr),
        result: row.result,
      })
    }
    return reports
  }

  /** Carte d'une proposition dans son état actuel. */
  async render(proposal: AiProposal, tr?: Translator): Promise<Message> {
    const t = tr ?? (await translator())
    let preview: ProposalPreview | null = null
    try {
      preview = this.previewOf(await proposalType(proposal.kind), proposal, t)
    } catch (error) {
      logger.warn({ err: error, proposalId: proposal.id }, 'aperçu de proposition impossible')
    }
    return this.card(proposal, preview, t)
  }

  /**
   * Carte : aperçu du type, statut, résultat ; boutons tant qu'elle est en
   * attente, retirés ensuite.
   */
  card(proposal: AiProposal, preview: ProposalPreview | null, tr: Translator): Message {
    const pending = proposal.status === 'pending'
    const result = proposal.result
    const fields: EmbedField[] = [...(preview?.fields ?? []), ...(result?.fields ?? [])]
    if (!pending)
      fields.push({ name: tr.t('proposals.status.label'), value: this.status(proposal, tr) })
    if (result?.error) fields.push({ name: tr.t('proposals.status.error'), value: result.error })
    const title =
      proposal.status === 'applied' && result?.title
        ? result.title
        : (preview?.title ?? tr.t('proposals.unknownTitle', { kind: proposal.kind }))
    return {
      embeds: [
        {
          title,
          url: proposal.status === 'applied' ? result?.url : undefined,
          description: preview?.description,
          color: STATUS_COLORS[proposal.status],
          fields,
          footer: pending ? tr.t('proposals.footer', { hours: PROPOSAL_TTL_HOURS }) : undefined,
        },
      ],
      components: pending
        ? [
            [
              {
                kind: 'button',
                customId: customId(PROPOSAL_PREFIX, 'apply', proposal.id),
                label: tr.t('proposals.apply'),
                style: 'success',
                emoji: '✅',
              },
              {
                kind: 'button',
                customId: customId(PROPOSAL_PREFIX, 'cancel', proposal.id),
                label: tr.t('proposals.cancel'),
                style: 'secondary',
                emoji: '❌',
              },
            ],
          ]
        : [],
    }
  }

  /**
   * Passe la proposition de `pending` à un statut final si elle n'a pas
   * expiré. Vrai pour l'unique interaction gagnante.
   */
  private async claim(
    id: number,
    status: 'applied' | 'cancelled',
    userId: string
  ): Promise<boolean> {
    const now = DateTime.now()
    const affected = await AiProposal.query()
      .where('id', id)
      .where('status', 'pending')
      .where('expires_at', '>', sqlTime(now))
      .update({ status, decided_by: userId, decided_at: sqlTime(now) })
    return Number(Array.isArray(affected) ? affected[0] : affected) > 0
  }

  private async markExpired(id: number, now: DateTime = DateTime.now()): Promise<boolean> {
    const affected = await AiProposal.query()
      .where('id', id)
      .where('status', 'pending')
      .update({ status: 'expired', decided_at: sqlTime(now) })
    return Number(Array.isArray(affected) ? affected[0] : affected) > 0
  }

  /**
   * Verrou perdu : déjà traitée par quelqu'un d'autre, ou expirée (la carte
   * est alors passée en « expirée », boutons retirés).
   */
  private async refused(proposal: AiProposal, tr: Translator): Promise<InteractionResult> {
    await proposal.refresh()
    if (proposal.status === 'pending' && (await this.markExpired(proposal.id))) {
      await proposal.refresh()
      return { type: 'update', message: await this.render(proposal, tr) }
    }
    if (proposal.status === 'expired') {
      return ephemeral(tr.t('proposals.errors.expired'), Colors.warning)
    }
    return ephemeral(tr.t('proposals.errors.alreadyHandled'), Colors.warning)
  }

  private status(proposal: AiProposal, tr: Translator): string {
    const user = proposal.decidedBy ? `<@${proposal.decidedBy}>` : '—'
    return tr.t(`proposals.status.${proposal.status}`, { user })
  }

  private previewOf(
    type: ProposalType<unknown>,
    proposal: AiProposal,
    tr: Translator
  ): ProposalPreview {
    return type.preview(proposal.payload, tr)
  }

  private async summaryOf(proposal: AiProposal, tr: Translator): Promise<string> {
    try {
      return (await proposalType(proposal.kind)).summary(proposal.payload, tr)
    } catch {
      return proposal.kind
    }
  }

  private errorText(error: unknown, proposal: AiProposal, tr: Translator): string {
    if (error instanceof ProposalInvalidError) return tr.t(error.key, error.params)
    logger.error({ err: error, proposalId: proposal.id }, 'proposition IA en échec')
    const detail = error instanceof Error ? error.message : String(error)
    return tr.t('proposals.errors.execution', { error: detail.slice(0, 300) })
  }

  /** Journal `#firefly-logs` : qui, quel type, quoi, résultat. */
  private async log(proposal: AiProposal, user: InteractionUser, tr: Translator): Promise<void> {
    const applied = proposal.status === 'applied'
    const what = await this.summaryOf(proposal, tr)
    const result = applied
      ? (proposal.result?.url ?? proposal.result?.summary ?? '—')
      : (proposal.result?.error ?? '—')
    await this.notifier.log({
      embeds: [
        {
          title: tr.t(applied ? 'proposals.log.applied' : 'proposals.log.failed'),
          description: what,
          color: applied ? Colors.success : Colors.danger,
          fields: [
            { name: tr.t('proposals.log.by'), value: user.mention, inline: true },
            {
              name: tr.t('proposals.log.kind'),
              value: tr.t(`proposals.kinds.${proposal.kind}`),
              inline: true,
            },
            { name: tr.t('proposals.log.result'), value: result },
          ],
          timestamp: new Date().toISOString(),
        },
      ],
    })
  }
}
