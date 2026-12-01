import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import CategorySync from '#features/category_sync'
import { lastDays } from '#lib/period'

export default class FireflyCategoriesSync extends BaseCommand {
  static commandName = 'firefly:categories:sync'
  static description =
    'Crée catégories et règles « Catégories » dans Firefly depuis les catégories en base'
  static options: CommandOptions = { startApp: true }

  @flags.boolean({ description: 'Affiche ce qui serait fait, sans rien modifier' })
  declare dryRun: boolean

  @flags.number({
    description: 'Reclasse aussi les N derniers mois (applique le groupe de règles)',
  })
  declare history?: number

  async run() {
    const sync = await this.app.container.make(CategorySync)
    const history = this.history ? lastDays(Math.round(this.history * 30.5)) : undefined
    const plan = await sync.run({ dryRun: this.dryRun, history })

    const list = (items: string[]) =>
      items.length ? items.map((i) => `  - ${i}`).join('\n') : '  (aucune)'
    this.logger.info(`Catégories à créer :\n${list(plan.createCategories)}`)
    if (plan.createGroup) this.logger.info('Groupe de règles « Catégories » à créer')
    this.logger.info(`Règles à créer :\n${list(plan.createRules)}`)
    this.logger.info(`Règles à mettre à jour :\n${list(plan.updateRules)}`)
    this.logger.info(`Règles à supprimer :\n${list(plan.deleteRules)}`)
    this.logger.info(`Règles inchangées : ${plan.unchangedRules}`)

    if (this.dryRun) {
      this.logger.warning('Simulation : rien n’a été modifié dans Firefly.')
    } else {
      this.logger.success(
        history
          ? `Synchronisé, historique reclassé du ${history.start} au ${history.end}.`
          : 'Synchronisé (historique non reclassé : ajouter --history=12).'
      )
    }
  }
}
