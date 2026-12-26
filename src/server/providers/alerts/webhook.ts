import 'server-only'

import { sendWebhook } from '~server/integrations/send'

import { ProviderError } from '../errors'
import type { AlertsPort } from './port'

/**
 * Sends a message to a chat, as the `{ "text": "..." }` that the incoming
 * webhooks of Slack, Mattermost and Google Chat take.
 *
 * It goes out the way the app's other webhooks do (sendWebhook), so it is
 * https only, follows no redirect and gives up after five seconds. The
 * chat has to be on the public internet.
 *
 * The address is a secret. No error and no log line has it, or what the
 * chat answered.
 */
export function createAlertWebhook(
  url: string,
  send: typeof sendWebhook = sendWebhook
): AlertsPort {
  return {
    async send({ text }) {
      const { outcome, statusCode } = await send({
        url,
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ text }),
      })
      if (outcome === 'delivered') return
      const code =
        statusCode === null ? outcome.toUpperCase() : `HTTP_${statusCode}`
      throw new ProviderError({
        code,
        retryable: true,
        provider: 'alerts',
        message: `The channel for alerts did not take a message (${code})`,
      })
    },
  }
}
