import {
  ButtonStyle,
  ComponentType,
  TextInputStyle,
  type APIActionRowComponent,
  type APIComponentInMessageActionRow,
  type APIEmbed,
  type APIModalInteractionResponseCallbackData,
  type RESTPostAPIChannelMessageJSONBody,
} from 'discord.js'
import { clip } from '#lib/format'
import type { Component, ComponentRow, Embed, Message, Modal } from '#types/messages'

/**
 * Limites de l'API Discord.
 */
const LIMITS = {
  title: 256,
  description: 4096,
  fieldName: 256,
  fieldValue: 1024,
  fields: 25,
  footer: 2048,
  buttonLabel: 80,
  selectOptions: 25,
  optionLabel: 100,
  optionDescription: 100,
  modalTitle: 45,
  inputLabel: 45,
} as const

const BUTTON_STYLES = {
  primary: ButtonStyle.Primary,
  secondary: ButtonStyle.Secondary,
  success: ButtonStyle.Success,
  danger: ButtonStyle.Danger,
} as const

export function renderEmbed(embed: Embed): APIEmbed {
  return {
    title: embed.title ? clip(embed.title, LIMITS.title) : undefined,
    description: embed.description ? clip(embed.description, LIMITS.description) : undefined,
    url: embed.url,
    color: embed.color,
    timestamp: embed.timestamp,
    footer: embed.footer ? { text: clip(embed.footer, LIMITS.footer) } : undefined,
    image: embed.image ? { url: `attachment://${embed.image}` } : undefined,
    fields: embed.fields?.slice(0, LIMITS.fields).map((field) => ({
      name: clip(field.name, LIMITS.fieldName),
      value: clip(field.value || '—', LIMITS.fieldValue),
      inline: field.inline,
    })),
  }
}

function renderComponent(component: Component): APIComponentInMessageActionRow {
  switch (component.kind) {
    case 'button':
      return {
        type: ComponentType.Button,
        custom_id: component.customId,
        label: clip(component.label, LIMITS.buttonLabel),
        style: BUTTON_STYLES[component.style ?? 'secondary'],
        emoji: component.emoji ? { name: component.emoji } : undefined,
        disabled: component.disabled,
      }
    case 'link':
      return {
        type: ComponentType.Button,
        style: ButtonStyle.Link,
        url: component.url,
        label: clip(component.label, LIMITS.buttonLabel),
        emoji: component.emoji ? { name: component.emoji } : undefined,
      }
    case 'select':
      return {
        type: ComponentType.StringSelect,
        custom_id: component.customId,
        placeholder: component.placeholder,
        disabled: component.disabled,
        options: component.options.slice(0, LIMITS.selectOptions).map((option) => ({
          label: clip(option.label, LIMITS.optionLabel),
          value: option.value,
          description: option.description
            ? clip(option.description, LIMITS.optionDescription)
            : undefined,
          emoji: option.emoji ? { name: option.emoji } : undefined,
          default: option.default,
        })),
      }
  }
}

export function renderRows(
  rows: ComponentRow[] = []
): APIActionRowComponent<APIComponentInMessageActionRow>[] {
  return rows
    .filter((row) => row.length > 0)
    .slice(0, 5)
    .map((row) => ({ type: ComponentType.ActionRow, components: row.map(renderComponent) }))
}

export function renderMessage(message: Message): RESTPostAPIChannelMessageJSONBody {
  return {
    content: message.content,
    embeds: message.embeds.slice(0, 10).map(renderEmbed),
    components: renderRows(message.components),
    allowed_mentions: { parse: [] },
  }
}

/**
 * Variante pour les réponses d'interaction discord.js (camelCase).
 */
export function renderPayload(message: Message): {
  content?: string
  embeds: APIEmbed[]
  components: APIActionRowComponent<APIComponentInMessageActionRow>[]
  allowedMentions: { parse: [] }
  files?: { attachment: Buffer; name: string }[]
} {
  return {
    content: message.content,
    embeds: message.embeds.slice(0, 10).map(renderEmbed),
    components: renderRows(message.components),
    allowedMentions: { parse: [] },
    files: message.files?.map((file) => ({ attachment: file.data, name: file.name })),
  }
}

export function renderModal(modal: Modal): APIModalInteractionResponseCallbackData {
  return {
    custom_id: modal.customId,
    title: clip(modal.title, LIMITS.modalTitle),
    components: modal.inputs.slice(0, 5).map((input) => ({
      type: ComponentType.ActionRow,
      components: [
        {
          type: ComponentType.TextInput,
          custom_id: input.customId,
          label: clip(input.label, LIMITS.inputLabel),
          style: input.style === 'paragraph' ? TextInputStyle.Paragraph : TextInputStyle.Short,
          value: input.value,
          placeholder: input.placeholder,
          required: input.required ?? true,
          max_length: input.maxLength,
        },
      ],
    })),
  }
}

/**
 * Copie d'un message avec tous ses composants interactifs désactivés
 * (les boutons-liens restent actifs).
 */
export function disableComponents(message: Message): Message {
  return {
    ...message,
    components: message.components?.map((row) =>
      row.map((component) =>
        component.kind === 'link' ? component : { ...component, disabled: true }
      )
    ),
  }
}
