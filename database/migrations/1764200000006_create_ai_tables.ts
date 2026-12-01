import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Conseils IA : consommation (plafond mensuel) et objectifs déclarés.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('ai_usage', (table) => {
      table.increments('id')
      // Mois de facturation local (AAAA-MM)
      table.string('month', 7).notNullable().index()
      // report | advice | anomalies | suggestions | goals
      table.string('usage').notNullable()
      // Modèle qui a réellement répondu (peut différer en cas de repli)
      table.string('model').notNullable()
      table.integer('input_tokens').notNullable().defaultTo(0)
      table.integer('output_tokens').notNullable().defaultTo(0)
      table.integer('cache_read_tokens').notNullable().defaultTo(0)
      table.integer('cache_write_tokens').notNullable().defaultTo(0)
      // Coût estimé en micro-dollars (entier : pas d'arrondi flottant cumulé)
      table.bigInteger('cost_micro_usd').notNullable().defaultTo(0)
      table.timestamp('created_at').notNullable()
    })

    this.schema.createTable('goals', (table) => {
      table.increments('id')
      // savings | project | reduce | free
      table.string('type').notNullable()
      table.string('label').notNullable()
      table.decimal('amount', 12, 2).nullable()
      // Compte (épargne, projet), budget ou catégorie (réduction) visé
      table.string('target').nullable()
      // budget | category | account
      table.string('target_kind').nullable()
      // Échéance d'un projet (AAAA-MM-JJ)
      table.string('due_date', 10).nullable()
      table.string('created_by').notNullable()
      table.timestamp('created_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('goals')
    this.schema.dropTable('ai_usage')
  }
}
