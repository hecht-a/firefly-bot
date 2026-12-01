import { BaseCommand, flags } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import CategorySuggestions, { type CounterpartUsage } from '#features/category_suggestions'
import { formatEuro } from '#lib/format'
import { lastDays } from '#lib/period'

/**
 * Aide au remplissage de config/categories.ts : commerçants, sources de
 * revenus et abonnements qui ne sont encore rattachés à aucune catégorie.
 */
export default class FireflyCategoriesSuggest extends BaseCommand {
  static commandName = 'firefly:categories:suggest'
  static description = 'Liste commerçants, revenus et abonnements pas encore classés en catégorie'
  static options: CommandOptions = { startApp: true }

  @flags.number({ description: 'Période analysée, en mois', default: 12 })
  declare months: number

  @flags.number({ description: 'Nombre maximal de commerçants affichés', default: 60 })
  declare limit: number

  async run() {
    const suggestions = await this.app.container.make(CategorySuggestions)
    const report = await suggestions.build(lastDays(Math.round(this.months * 30.5)))

    this.logger.info(
      `Dépenses encore sans catégorie, par commerçant (${report.merchants.length}), par montant total :`
    )
    for (const m of report.merchants.slice(0, this.limit)) this.logger.log(line(m))

    this.logger.info(`\nRevenus encore sans catégorie, par source (${report.sources.length}) :`)
    for (const s of report.sources) this.logger.log(line(s))

    this.logger.info(`\nAbonnements non classés (${report.bills.length}) :`)
    for (const b of report.bills) this.logger.log(`  '${b}',`)

    // Extrait prêt à coller : commerçants regroupés par catégorie suggérée.
    const bySuggestion = new Map<string, string[]>()
    for (const m of report.merchants.slice(0, this.limit)) {
      const key = m.suggestion ?? '(à choisir)'
      bySuggestion.set(key, [...(bySuggestion.get(key) ?? []), m.name])
    }
    this.logger.info('\nSuggestion à copier dans config/categories.ts (à vérifier) :')
    for (const [category, names] of bySuggestion) {
      this.logger.log(`  // ${category}`)
      this.logger.log(
        `  merchants: [${names.map((n) => `'${n.replace(/'/g, "\\'")}'`).join(', ')}],`
      )
    }
  }
}

function line(usage: CounterpartUsage): string {
  const budget = usage.budget ? ` · ${usage.budget}` : ''
  const hint = usage.suggestion ? ` → ${usage.suggestion} ?` : ''
  return `  '${usage.name}' · ${usage.count} op. · ${formatEuro(usage.total)}${budget}${hint}`
}
