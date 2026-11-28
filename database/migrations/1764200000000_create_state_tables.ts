import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * État du bot : tout ce qui garantit l'idempotence (pas de double alerte,
 * pas de double modification) et la survie des boutons aux redémarrages.
 */
export default class extends BaseSchema {
  async up() {
    /**
     * Journaux Firefly déjà analysés (webhook ou passage horaire).
     */
    this.schema.createTable('seen_journals', (table) => {
      table.string('journal_id').primary()
      table.string('group_id').notNullable()
      // alerted | clean | large
      table.string('outcome').notNullable()
      table.timestamp('created_at').notNullable()
    })

    /**
     * Message Discord d'alerte lié à une transaction.
     */
    this.schema.createTable('alert_messages', (table) => {
      table.increments('id')
      table.string('journal_id').notNullable().index()
      table.string('group_id').notNullable()
      table.string('channel_id').notNullable()
      table.string('message_id').notNullable().unique()
      // pending | handled | ignored
      table.string('status').notNullable().defaultTo('pending')
      table.string('handled_by').nullable()
      table.string('resolution').nullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('updated_at').notNullable()
    })

    /**
     * Seuils de budget déjà signalés (un par budget, mois et niveau).
     */
    this.schema.createTable('budget_alerts', (table) => {
      table.increments('id')
      table.string('budget_id').notNullable()
      table.string('month', 7).notNullable()
      table.integer('level').notNullable()
      table.timestamp('created_at').notNullable()
      table.unique(['budget_id', 'month', 'level'])
    })

    /**
     * Alertes d'abonnement déjà envoyées (prix changé, paiement manquant).
     */
    this.schema.createTable('bill_alerts', (table) => {
      table.increments('id')
      table.string('bill_id').notNullable()
      // price_changed | missing
      table.string('kind').notNullable()
      // journal concerné (prix) ou date attendue (manquant)
      table.string('reference').notNullable()
      table.timestamp('created_at').notNullable()
      table.unique(['bill_id', 'kind', 'reference'])
    })

    /**
     * Petites valeurs persistantes (secret du webhook, rappels envoyés…).
     */
    this.schema.createTable('bot_states', (table) => {
      table.string('key').primary()
      table.text('value').notNullable()
      table.timestamp('updated_at').notNullable()
    })
  }

  async down() {
    this.schema.dropTable('bot_states')
    this.schema.dropTable('bill_alerts')
    this.schema.dropTable('budget_alerts')
    this.schema.dropTable('alert_messages')
    this.schema.dropTable('seen_journals')
  }
}
