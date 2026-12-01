import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Catégories et leurs correspondances (commerçants, sources, abonnements),
 * modifiables à chaud avec `/categorie`. Remplacent config/categories.ts.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('category_definitions', (table) => {
      table.increments('id')
      table.string('name').notNullable()
      // expense | income
      table.string('kind').notNullable().defaultTo('expense')
      table.string('budget').nullable()
      table.boolean('fallback').notNullable().defaultTo(false)
      table.integer('position').notNullable().defaultTo(0)
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()
    })
    // Unicité insensible à la casse (comme les noms de catégories Firefly).
    this.schema.raw(
      'CREATE UNIQUE INDEX category_definitions_name_unique ON category_definitions (name COLLATE NOCASE)'
    )

    this.schema.createTable('category_matchers', (table) => {
      table.increments('id')
      table
        .integer('category_id')
        .unsigned()
        .notNullable()
        .references('id')
        .inTable('category_definitions')
        .onDelete('CASCADE')
      // merchant | source | bill
      table.string('type').notNullable()
      table.string('value').notNullable()
      table.timestamp('created_at').notNullable()
    })
    // Un commerçant (ou une source, un abonnement) appartient à une seule catégorie.
    this.schema.raw(
      'CREATE UNIQUE INDEX category_matchers_type_value_unique ON category_matchers (type, value COLLATE NOCASE)'
    )
  }

  async down() {
    this.schema.dropTable('category_matchers')
    this.schema.dropTable('category_definitions')
  }
}
