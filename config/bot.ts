import env from '#start/env'

/**
 * Configuration métier du bot, issue des variables d'environnement validées.
 */
const botConfig = {
  ownerId: env.get('DISCORD_OWNER_ID'),
  guildId: env.get('DISCORD_GUILD_ID'),
  channels: {
    finances: env.get('CHANNEL_FINANCES'),
    reports: env.get('CHANNEL_REPORTS'),
    logs: env.get('CHANNEL_LOGS'),
  },
  firefly: {
    url: env.get('FIREFLY_URL'),
    publicUrl: env.get('FIREFLY_PUBLIC_URL').replace(/\/$/, ''),
    webhookUrl: env.get('FIREFLY_WEBHOOK_URL') ?? 'http://firefly-bot:3333/webhooks/firefly',
  },
  /** Seuil des grosses dépenses, en euros. */
  alertThreshold: env.get('ALERT_THRESHOLD'),
  /** Comptes d'actif comptés comme épargne dans le rapport mensuel. */
  savingsAccounts: env
    .get('SAVINGS_ACCOUNTS')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean),
  /** Compte courant utilisé par `/depense`. */
  checkingAccount: env.get('CHECKING_ACCOUNT') ?? 'Compte Courant Crédit Agricole',
  /** Expiration du consentement bancaire (AAAA-MM-JJ). */
  consentExpires: env.get('CONSENT_EXPIRES'),
  /** Groupes de règles Firefly où le bot crée ses règles. */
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
  ruleGroups: {
    labels: 'Libellés',
    budgets: 'Budgets',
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
