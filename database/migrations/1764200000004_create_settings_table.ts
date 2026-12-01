import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Réglages métier modifiables à chaud (`/config`), une ligne par clé,
 * valeur JSON. Les valeurs initiales sont reprises de l'environnement.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('settings', (table) => {
      table.string('key').primary()
      table.text('value').notNullable()
      table.string('updated_by').nullable()
      table.timestamp('updated_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('settings')
  }
}
