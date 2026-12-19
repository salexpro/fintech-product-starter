/**
 * What a webhook URL may look like. This reads the text only. Where the
 * name leads is checked when a delivery is made, against the addresses
 * it resolves to then (src/server/integrations/addresses.ts): a name
 * can lead somewhere else tomorrow.
 */
export const WEBHOOK_URL_MAX = 2_000

export const WEBHOOK_URL_REASONS = [
  'NOT_A_URL',
  'NOT_HTTPS',
  'HAS_CREDENTIALS',
  'HAS_FRAGMENT',
  'TOO_LONG',
] as const
export type WebhookUrlReason = (typeof WEBHOOK_URL_REASONS)[number]

export const WEBHOOK_URL_COPY: Record<WebhookUrlReason, string> = {
  NOT_A_URL:
    'Enter a whole address, such as https://hooks.example.org/payments.',
  NOT_HTTPS: 'The address has to start with https.',
  HAS_CREDENTIALS: 'Take the user name and password out of the address.',
  HAS_FRAGMENT: 'Take the part after # out of the address.',
  TOO_LONG: `The address can have at most ${WEBHOOK_URL_MAX} characters.`,
}

export type WebhookUrlCheck =
  | { ok: true; url: string }
  | { ok: false; reason: WebhookUrlReason; message: string }

const refuse = (reason: WebhookUrlReason): WebhookUrlCheck => ({
  ok: false,
  reason,
  message: WEBHOOK_URL_COPY[reason],
})

/** Reads a webhook URL, and gives it back in the one form it is kept in. */
export function checkWebhookUrl(text: string): WebhookUrlCheck {
  if (text.trim().length > WEBHOOK_URL_MAX) return refuse('TOO_LONG')
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    return refuse('NOT_A_URL')
  }
  if (url.protocol !== 'https:') return refuse('NOT_HTTPS')
  if (url.username !== '' || url.password !== '') {
    return refuse('HAS_CREDENTIALS')
  }
  if (url.hash !== '') return refuse('HAS_FRAGMENT')
  return { ok: true, url: url.href }
}

/**
 * A URL as shown to someone who reads the area and cannot manage it:
 * its scheme, host and port, and `/…` in place of any path or query,
 * since either can hold a token. The audit log keeps the host alone.
 */
export function maskedWebhookUrl(url: string): string {
  const { protocol, host, pathname, search } = new URL(url)
  return `${protocol}//${host}/${pathname === '/' && !search ? '' : '…'}`
}
