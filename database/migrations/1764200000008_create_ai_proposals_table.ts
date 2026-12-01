import { BaseSchema } from '@adonisjs/lucid/schema'

/**
 * Propositions d'actions IA (« l'IA propose, l'humain valide, le bot exécute ») :
 * une ligne par carte ✅ Appliquer / ❌ Annuler.
 */
export default class extends BaseSchema {
  protected tableName = 'ai_proposals'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.increments('id')
      // Type de proposition (transaction, rule, bulk…) : chaîne libre validée
      // par le registre côté code, pour ajouter un type sans migration.
      table.string('kind', 32).notNullable()
      // Données validées (JSON)
      table.text('payload').notNullable()
      // pending | applied | cancelled | expired | failed
      table.string('status', 16).notNullable().defaultTo('pending').index()
      // Fil /advice d'origine (null pour /expense)
      table.string('thread_id').nullable().index()
      // Salon (ou fil) de la carte, et message une fois connu
      table.string('channel_id').notNullable()
      table.string('message_id').nullable()
      table.string('created_by').notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('expires_at').notNullable().index()
      table.string('decided_by').nullable()
      table.timestamp('decided_at').nullable()
      // Résultat d'exécution ou erreur (JSON)
      table.text('result').nullable()
      // Décision déjà communiquée à l'IA du fil (tour suivant de /advice)
      table.boolean('reported').notNullable().defaultTo(false)
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
