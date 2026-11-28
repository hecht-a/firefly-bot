import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Libellé brut et budget au moment de l'alerte : le bouton « Créer une
 * règle » ouvre son modal sans appeler Firefly (fenêtre de 3 s de Discord).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('alert_messages', (table) => {
      table.text('description').nullable()
      table.string('budget_name').nullable()
    })
  }

  async down() {
    this.schema.alterTable('alert_messages', (table) => {
      table.dropColumn('description')
      table.dropColumn('budget_name')
    })
  }
}
