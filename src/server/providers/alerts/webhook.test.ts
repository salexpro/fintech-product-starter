import { describe, expect, it, vi } from 'vitest'

import type { sendWebhook, SendResult } from '~server/integrations/send'

import { ProviderError } from '../errors'
import type { AlertMessage } from './port'
import { createAlertWebhook } from './webhook'

const URL = 'https://chat.example.org/hooks/secret-of-the-channel'

const MESSAGE: AlertMessage = {
  id: '7',
  alertId: '5b0c1d2e-0000-4000-8000-000000000007',
  kind: 'opened',
  severity: 'now',
  text: 'Now: Background work is stopped.\nhttps://app.example.org/ops/alerts',
}

const answering = (result: Partial<SendResult>) =>
  vi.fn<typeof sendWebhook>(async () => ({
    outcome: 'delivered',
    statusCode: 200,
    durationMs: 12,
    ...result,
  }))

describe('the chat', () => {
  it('gets the text, and nothing else: some refuse a field they do not know', async () => {
    const send = answering({})
    await createAlertWebhook(URL, send).send(MESSAGE)
    expect(send).toHaveBeenCalledExactlyOnceWith({
      url: URL,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ text: MESSAGE.text }),
    })
  })

  it.each([
    [{ outcome: 'http_status', statusCode: 404 }, 'HTTP_404'],
    [{ outcome: 'http_status', statusCode: 500 }, 'HTTP_500'],
    [{ outcome: 'redirect', statusCode: 302 }, 'HTTP_302'],
    [{ outcome: 'timeout', statusCode: null }, 'TIMEOUT'],
    [{ outcome: 'name_not_found', statusCode: null }, 'NAME_NOT_FOUND'],
    [{ outcome: 'address_refused', statusCode: null }, 'ADDRESS_REFUSED'],
  ] as const)(
    'did not take it: %o is %s, to try again',
    async (result, code) => {
      const error = await createAlertWebhook(URL, answering(result))
        .send(MESSAGE)
        .catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(ProviderError)
      // Tried again whatever it is: a revoked address is put right by a person
      expect(error).toMatchObject({ code, retryable: true, provider: 'alerts' })
      expect(JSON.stringify([String(error), error])).not.toContain('secret')
    }
  )
})
