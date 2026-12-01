import { inject } from '@adonisjs/core'
import { CategoryError, CategoryRepository } from '#services/category_repository'
import { FireflyCatalog } from '#services/firefly_catalog'
import type { Translator } from '#lib/i18n'
import { asObject, checkName, sameName } from '#features/proposals/checks'
import {
  ProposalInvalidError,
  type ProposalOutcome,
  type ProposalPreview,
  type ProposalType,
} from '#features/proposals/types'

/*
 * A6 — créer une catégorie de dépense, par le même chemin que
 * `/categories add` (dépôt du bot, sans budget). Comme la commande, rien
 * n'est écrit dans Firefly : la catégorie y est créée par `/categories sync`.
 */

export interface CategoryPayload {
  name: string
}

@inject()
export default class CategoryProposal implements ProposalType<CategoryPayload> {
  constructor(
    private readonly repository: CategoryRepository,
    private readonly catalog: FireflyCatalog
  ) {}

  async validate(raw: unknown): Promise<CategoryPayload> {
    const name = checkName(asObject(raw).name)
    await this.ensureNew(name)
    return { name }
  }

  async revalidate(payload: CategoryPayload): Promise<CategoryPayload> {
    checkName(payload.name)
    await this.catalog.invalidate()
    await this.ensureNew(payload.name)
    return payload
  }

  preview(p: CategoryPayload, tr: Translator): ProposalPreview {
    return {
      title: tr.t('proposals.category.title', { name: p.name }),
      description: tr.t('proposals.category.description'),
      fields: [{ name: tr.t('proposals.category.name'), value: p.name, inline: true }],
    }
  }

  summary(p: CategoryPayload, tr: Translator): string {
    return tr.t('proposals.category.summary', { name: p.name })
  }

  async apply(p: CategoryPayload, tr: Translator): Promise<ProposalOutcome> {
    try {
      await this.repository.add({ name: p.name, kind: 'expense', budget: undefined })
    } catch (error) {
      if (error instanceof CategoryError && error.code === 'exists') {
        throw new ProposalInvalidError('proposals.category.invalid.exists', { name: p.name })
      }
      throw error
    }
    return {
      summary: this.summary(p, tr),
      fields: [{ name: tr.t('proposals.category.next'), value: tr.t('categories.syncReminder') }],
    }
  }

  /** Aucune catégorie du même nom, ni dans le bot, ni dans Firefly (casse ignorée). */
  private async ensureNew(name: string): Promise<void> {
    const config = await this.repository.load()
    const known = [
      ...config.categories.map((c) => c.name),
      ...(await this.catalog.categories()).map((c) => c.name),
    ].find((existing) => sameName(existing, name))
    if (known) throw new ProposalInvalidError('proposals.category.invalid.exists', { name: known })
  }
}
