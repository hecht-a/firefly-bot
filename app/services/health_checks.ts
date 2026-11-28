import app from '@adonisjs/core/services/app'
import { BaseCheck, Result } from '@adonisjs/core/health'
import { FireflyClient } from '#services/firefly_client'
import { DiscordService } from '#discord/discord_service'

/**
 * Firefly répond sur `/api/v1/about`.
 */
export class FireflyCheck extends BaseCheck {
  name = 'Firefly III'

  async run() {
    try {
      const firefly = await app.container.make(FireflyClient)
      await firefly.ping()
      return Result.ok('API joignable')
    } catch (error) {
      return Result.failed('API injoignable', error as Error)
    }
  }
}

/**
 * Le client Discord est connecté à la gateway.
 */
export class DiscordCheck extends BaseCheck {
  name = 'Discord'

  async run() {
    const discord = await app.container.make(DiscordService)
    return discord.isReady ? Result.ok('Gateway connectée') : Result.failed('Gateway déconnectée')
  }
}
