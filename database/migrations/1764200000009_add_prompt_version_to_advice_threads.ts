import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * `/advice` : version des consignes et outils à l'ouverture du fil. Un fil
 * d'une autre version est clos au message suivant (historique incompatible).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('advice_threads', (table) => {
      // Nul pour les fils ouverts avant cette colonne : clos au message suivant.
      table.string('prompt_version', 32).nullable()
    })
  }

  async down() {
    this.schema.alterTable('advice_threads', (table) => {
      table.dropColumn('prompt_version')
    })
  }
}
