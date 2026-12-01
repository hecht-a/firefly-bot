import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * `/advice` : conversations en fil Discord et notes de mémoire.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.createTable('advice_threads', (table) => {
      table.increments('id')
      // Fil Discord de la conversation
      table.string('thread_id').notNullable().unique()
      // Salon parent du fil
      table.string('channel_id').notNullable()
      // Auteur de la question de départ
      table.string('user_id').notNullable()
      // open | closed
      table.string('status').notNullable().defaultTo('open').index()
      // Échanges (question + réponse) déjà faits
      table.integer('exchanges').notNullable().defaultTo(0)
      // Historique complet de l'API (JSON), vidé à la clôture
      table.text('messages').notNullable().defaultTo('[]')
      // Fil clos : réponse « ouvre un nouveau /advice » déjà donnée
      table.boolean('closed_notice_sent').notNullable().defaultTo(false)
      table.timestamp('last_activity_at').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('closed_at').nullable()
    })

    this.schema.createTable('advice_notes', (table) => {
      table.increments('id')
      table.string('thread_id').notNullable()
      // Note résumée (200 caractères au plus)
      table.string('content', 200).notNullable()
      table.timestamp('created_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('advice_notes')
    this.schema.dropTable('advice_threads')
  }
}
