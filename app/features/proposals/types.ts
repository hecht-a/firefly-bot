import type { Translator } from '#lib/i18n'
import type { EmbedField } from '#types/messages'

/*
 * Contrat d'un type de proposition d'action IA (« l'IA propose, l'humain
 * valide, le bot exécute »). Chaque type (transaction, rule, bulk…) est
 * enregistré dans `#features/proposals/registry` ; le service `Proposals`
 * s'occupe du reste (base, carte, boutons, verrou, expiration, journal).
 */

/**
 * Proposition refusée par le bot (nom inconnu, montant hors bornes…). Le
 * message traduit `tr.t(key, params)` est montré à l'utilisateur, ou renvoyé à
 * l'IA comme résultat d'outil pour qu'elle reformule.
 */
export class ProposalInvalidError extends Error {
  constructor(
    readonly key: string,
    readonly params: Record<string, unknown> = {}
  ) {
    super(`proposition invalide : ${key}`)
    this.name = 'ProposalInvalidError'
  }
}

/** Qui propose, et où la carte est affichée. */
export interface ProposalContext {
  /** Utilisateur Discord à l'origine de la demande. */
  userId: string
  /** Salon (ou fil) où la carte est postée. */
  channelId: string
  /** Fil `/advice` d'origine, pour renvoyer la décision à l'IA. */
  threadId?: string | null
}

/** Contenu propre au type de la carte de proposition. */
export interface ProposalPreview {
  title: string
  description?: string
  fields: EmbedField[]
}

/** Résultat d'une exécution réussie. */
export interface ProposalOutcome {
  /** Titre de la carte une fois appliquée (défaut : titre de l'aperçu). */
  title?: string
  /** Une ligne lisible (« Dépense de 12,00 € créée »), journal et IA. */
  summary: string
  /** Lien Firefly (titre de la carte). */
  url?: string
  /** Champs ajoutés à la carte après exécution. */
  fields?: EmbedField[]
  /** Données renvoyées à l'IA / conservées en base. */
  data?: Record<string, unknown>
}

/**
 * Type de proposition. `P` est le payload validé, stocké en JSON.
 *
 *  - `validate` : à la création, sur l'entrée brute (sortie de l'IA). Vérifie
 *    bornes et noms dans les listes Firefly, et renvoie le payload normalisé
 *    (il peut l'enrichir : aperçu chiffré, état « avant » des opérations…).
 *    Lève `ProposalInvalidError`.
 *  - `revalidate` : juste avant l'exécution, sur le payload enregistré
 *    (budget toujours existant…). Défaut : `validate`. Lève `ProposalInvalidError`
 *    (la proposition passe alors en `failed`).
 *  - `preview` : champs de la carte, purs (calculés depuis le payload seul).
 *  - `summary` : une ligne pour le journal `#firefly-logs` et pour l'IA.
 *  - `apply` : exécution par le bot (jamais par l'IA). Une exception = échec,
 *    sans nouvel essai automatique.
 */
export interface ProposalType<P = unknown> {
  validate(input: unknown, tr: Translator): Promise<P>
  revalidate?(payload: P, tr: Translator): Promise<P>
  preview(payload: P, tr: Translator): ProposalPreview
  summary(payload: P, tr: Translator): string
  apply(payload: P, tr: Translator): Promise<ProposalOutcome>
}
