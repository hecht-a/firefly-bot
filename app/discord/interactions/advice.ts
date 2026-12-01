import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import botConfig from '#config/bot'
import Advice, { threadName } from '#features/advice'
import { AiUnavailableError } from '#services/ai/ai_client'
import { translator, type Translator } from '#lib/i18n'
import { Colors, type InteractionResult } from '#types/messages'
import { warningReply } from '#discord/replies'
import type { CommandContext, SlashCommand, ThreadMessageHandler } from '#discord/types'

/*
 * `/advice` (U2) : textes `advice.*` (réponses) et `commands.advice.*`
 * (définition de la commande) dans resources/lang/<langue>/. La conversation
 * se poursuit dans le fil ouvert par `ask` (voir `messageHandlers`).
 */

const advice = () => app.container.make(Advice)

const text = (value: string | number | undefined) =>
  typeof value === 'string' ? value.trim() : value === undefined ? '' : String(value)

type Handler = (ctx: CommandContext, tr: Translator) => Promise<InteractionResult>

const subcommandHandlers: Record<string, Handler> = {
  async ask(ctx, tr) {
    const question = text(ctx.options.question)
    if (!question) return warningReply(tr.t('advice.emptyQuestion'))
    if (!ctx.channel?.openThread) return warningReply(tr.t('advice.noThread'))
    const service = await advice()
    try {
      await service.ensureAvailable()
    } catch (error) {
      if (error instanceof AiUnavailableError) {
        return warningReply(tr.t(`ai.unavailable.${error.reason}`))
      }
      throw error
    }
    const thread = await ctx.channel.openThread(threadName(question))
    const { answered } = await service.open({
      threadId: thread.id,
      channelId: ctx.channel.id,
      userId: ctx.user.id,
      question,
      mentionRequired: !botConfig.messageContent,
      io: thread.io,
    })
    // La réponse arrive dans le fil ; la commande rend la main tout de suite.
    answered.catch((error) => logger.error({ err: error }, 'réponse /advice non postée'))
    return {
      type: 'reply',
      message: {
        embeds: [
          { description: tr.t('advice.threadOpened', { url: thread.url }), color: Colors.info },
        ],
      },
    }
  },

  async forget(_ctx, tr) {
    const count = await (await advice()).forget()
    return {
      type: 'reply',
      ephemeral: true,
      message: {
        embeds: [{ description: tr.t('advice.forgotten', { count }), color: Colors.success }],
      },
    }
  },
}

export const commands: SlashCommand[] = [
  {
    name: 'advice',
    access: 'actor',
    ephemeral: false,
    subcommands: [
      {
        name: 'ask',
        options: [{ name: 'question', type: 'string', required: true, maxLength: 1000 }],
      },
      { name: 'forget' },
    ],

    async handle(ctx) {
      const tr = await translator()
      const handler = ctx.subcommand ? subcommandHandlers[ctx.subcommand] : undefined
      if (!handler) return warningReply(tr.t('advice.unknownSubcommand'))
      return handler(ctx, tr)
    },
  },
]

export const messageHandlers: ThreadMessageHandler[] = [
  {
    async handle(message, io) {
      await (await advice()).onMessage(message, io)
    },
  },
]
