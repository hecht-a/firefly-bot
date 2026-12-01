import env from '#start/env'

/**
 * Infrastructure du bot, issue des variables d'environnement validées.
 *
 * Les réglages métier (salons, seuils, comptes, groupes de règles, planning,
 * langue, droits…) sont en base et modifiables à chaud : SettingsService,
 * commande `/config`.
 */
const botConfig = {
  /** Propriétaire initial : toujours autorisé, même sans rôle configuré. */
  ownerId: env.get('DISCORD_OWNER_ID'),
  guildId: env.get('DISCORD_GUILD_ID'),
  /** Intent privilégié Message Content (fils `/advice`), à activer aussi dans le portail. */
  messageContent: env.get('DISCORD_MESSAGE_CONTENT') ?? false,
  firefly: {
    url: env.get('FIREFLY_URL'),
    publicUrl: env.get('FIREFLY_PUBLIC_URL').replace(/\/$/, ''),
    webhookUrl: env.get('FIREFLY_WEBHOOK_URL') ?? 'http://firefly-bot:3333/webhooks/firefly',
  },
  /** Data importer, pour l'import forcé (`/import`). */
  importer: {
    url: env.get('IMPORTER_URL') ?? 'http://firefly_iii_importer:8080',
    directory: env.get('IMPORTER_DIRECTORY') ?? '/import',
    /** Imports forcés autorisés par jour (PSD2 : ~4 accès automatiques/jour, import du soir compris). */
    maxPerDay: 2,
    /** Écart minimal entre deux imports forcés, en minutes. */
    minIntervalMinutes: 60,
    /** Au-delà, un import resté « en cours » est considéré comme interrompu. */
    staleAfterMinutes: 30,
  },
} as const

export default botConfig

/**
 * Lien public vers un groupe de transactions dans Firefly.
 */
export function transactionUrl(groupId: string): string {
  return `${botConfig.firefly.publicUrl}/transactions/show/${groupId}`
}

/**
 * Lien public vers une recherche Firefly.
 */
export function searchUrl(query: string): string {
  return `${botConfig.firefly.publicUrl}/search?search=${encodeURIComponent(query)}`
}

/** Lien public vers une règle Firefly (édition). */
export function ruleUrl(ruleId: string): string {
  return `${botConfig.firefly.publicUrl}/rules/edit/${ruleId}`
}

/** Lien public vers un budget Firefly. */
export function budgetUrl(budgetId: string): string {
  return `${botConfig.firefly.publicUrl}/budgets/show/${budgetId}`
}

/** Lien public vers une tirelire Firefly. */
export function piggyBankUrl(piggyBankId: string): string {
  return `${botConfig.firefly.publicUrl}/piggy-banks/show/${piggyBankId}`
}
