import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Imports bancaires forcés depuis Discord : sert à limiter leur nombre
 * (contrainte PSD2) et à éviter deux imports simultanés.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('manual_imports', (table) => {
      table.increments('id')
      table.string('requested_by').notNullable()
      // running | success | failed | unknown
      table.string('status').notNullable()
      // Jour local (AAAA-MM-JJ) pour le plafond journalier
      table.string('day', 10).notNullable().index()
      table.integer('created_count').nullable()
      table.text('error').nullable()
      table.timestamp('started_at').notNullable()
      table.timestamp('finished_at').nullable()
    })
  }

  async down() {
    this.schema.dropTable('manual_imports')
  }
}
