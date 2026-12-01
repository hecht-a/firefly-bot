import {
  ApplicationCommandOptionType,
  ChannelType,
  PermissionFlagsBits,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
} from 'discord.js'
import i18nManager from '@adonisjs/i18n/services/main'
import type { I18n } from '@adonisjs/i18n'
import type { CommandOption, SlashCommand, SubcommandDefinition } from '#discord/types'

/**
 * Définition des commandes slash envoyée à Discord, traduite depuis
 * `resources/lang/<langue>/commands.json`.
 *
 * Les noms par défaut sont ceux du code (anglais) : Discord les renvoie
 * toujours dans les interactions, quelle que soit la langue du client. Les
 * descriptions par défaut sont les textes anglais ; Discord affiche le nom et
 * la description traduits selon la langue du client de chaque membre
 * (`name_localizations`, `fr` depuis resources/lang/fr).
 *
 * Clés (identifiants anglais du code), sous `commands.<commande>` :
 *  - `name` (nom traduit), `description`
 *  - `options.<option>.name|description|choices.<valeur>`
 *  - `subcommands.<sous-commande>.name|description|options.<option>…`
 *    (une option absente de la sous-commande est cherchée dans les options
 *    de la commande : les options partagées n'y sont écrites qu'une fois)
 */

/** Langues Discord renseignées pour chaque traduction. */
const DISCORD_LOCALES = { fr: ['fr'], en: ['en-US', 'en-GB'] } as const

export interface CommandLanguages {
  fr: I18n
  en: I18n
}

type Localizations = Record<string, string>

const OPTION_TYPES = {
  string: ApplicationCommandOptionType.String,
  number: ApplicationCommandOptionType.Number,
  integer: ApplicationCommandOptionType.Integer,
  boolean: ApplicationCommandOptionType.Boolean,
  channel: ApplicationCommandOptionType.Channel,
  role: ApplicationCommandOptionType.Role,
} as const

export class MissingCommandTranslationError extends Error {
  constructor(readonly key: string) {
    super(`Traduction anglaise manquante pour la commande slash : ${key}`)
    this.name = 'MissingCommandTranslationError'
  }
}

class Localizer {
  constructor(private readonly langs: CommandLanguages) {}

  /** Message de la langue elle-même (sans repli sur une autre langue). */
  private own(lang: I18n, key: string): string | undefined {
    return lang.hasMessage(key) ? lang.t(key) : undefined
  }

  has(key: string): boolean {
    return this.own(this.langs.en, key) !== undefined
  }

  /** Texte par défaut (anglais) et traductions ; `fallback` si la clé anglaise manque. */
  text(key: string, fallback?: string): { value: string; localizations: Localizations } {
    const en = this.own(this.langs.en, key) ?? fallback
    if (en === undefined) throw new MissingCommandTranslationError(key)
    const fr = this.own(this.langs.fr, key) ?? en
    return { value: en, localizations: this.spread(fr, en) }
  }

  /** Traductions d'un nom ; le nom par défaut reste celui du code. */
  name(key: string, defaultName: string): Localizations {
    const fr = this.own(this.langs.fr, key) ?? defaultName
    const en = this.own(this.langs.en, key) ?? defaultName
    return this.spread(fr, en)
  }

  private spread(fr: string, en: string): Localizations {
    return Object.fromEntries([
      ...DISCORD_LOCALES.fr.map((locale) => [locale, fr]),
      ...DISCORD_LOCALES.en.map((locale) => [locale, en]),
    ])
  }
}

function apiOption(localizer: Localizer, path: string, option: CommandOption) {
  const description = localizer.text(`${path}.description`, option.description)
  return {
    type: OPTION_TYPES[option.type],
    name: option.name,
    name_localizations: localizer.name(`${path}.name`, option.name),
    description: description.value,
    description_localizations: description.localizations,
    required: option.required ?? false,
    autocomplete: option.autocomplete,
    min_value: option.minValue,
    max_length: option.maxLength,
    choices: option.choices?.map((choice) => {
      const label = localizer.text(`${path}.choices.${choice.value}`, choice.name)
      return { name: label.value, name_localizations: label.localizations, value: choice.value }
    }),
    // Salons où le bot peut poster.
    channel_types:
      option.type === 'channel'
        ? [ChannelType.GuildText, ChannelType.GuildAnnouncement]
        : undefined,
  }
}

function apiSubcommand(localizer: Localizer, commandPath: string, sub: SubcommandDefinition) {
  const path = `${commandPath}.subcommands.${sub.name}`
  const description = localizer.text(`${path}.description`, sub.description)
  return {
    type: ApplicationCommandOptionType.Subcommand as const,
    name: sub.name,
    name_localizations: localizer.name(`${path}.name`, sub.name),
    description: description.value,
    description_localizations: description.localizations,
    options: (sub.options ?? []).map((option) => {
      const own = `${path}.options.${option.name}`
      const shared = `${commandPath}.options.${option.name}`
      return apiOption(localizer, localizer.has(`${own}.description`) ? own : shared, option)
    }),
  }
}

/**
 * Corps de `PUT /applications/:id/guilds/:id/commands`. Lève
 * MissingCommandTranslationError si une description anglaise manque.
 */
export function buildCommandsBody(
  commands: SlashCommand[],
  langs: CommandLanguages = { fr: i18nManager.locale('fr'), en: i18nManager.locale('en') }
): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  const localizer = new Localizer(langs)
  return commands.map((command) => {
    const path = `commands.${command.name}`
    const description = localizer.text(`${path}.description`, command.description)
    return {
      name: command.name,
      name_localizations: localizer.name(`${path}.name`, command.name),
      description: description.value,
      description_localizations: description.localizations,
      options: command.subcommands
        ? command.subcommands.map((sub) => apiSubcommand(localizer, path, sub))
        : (command.options ?? []).map((option) =>
            apiOption(localizer, `${path}.options.${option.name}`, option)
          ),
      // Commandes d'administration masquées aux membres sans « Gérer le serveur ».
      default_member_permissions:
        command.access === 'admin' ? String(PermissionFlagsBits.ManageGuild) : undefined,
    }
  }) as RESTPostAPIChatInputApplicationCommandsJSONBody[]
}
