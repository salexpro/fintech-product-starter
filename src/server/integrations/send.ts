import 'server-only'

import { lookup } from 'node:dns/promises'
import { request as httpsRequest, type RequestOptions } from 'node:https'
import { isIP } from 'node:net'

import { checkWebhookUrl } from '~domain/integrations/webhook-url'
import type { WebhookOutcome } from '~domain/integrations/webhooks'

import { isPublicAddress } from './addresses'

/**
 * The one place that makes a call to a URL a person typed.
 *
 * The app runs inside a network that trusts it, so a URL must not be
 * able to point it at that network:
 *
 * - https only, and no user name or password in the URL.
 * - The name is resolved once, here, and every address it has must be
 *   public (addresses.ts). One private address among public ones
 *   refuses the call.
 * - The connection goes to the address that was checked. Nothing looks
 *   the name up again, so a name that answers differently the second
 *   time gets nowhere. The certificate is still checked for the name.
 * - A redirect is an answer, not an instruction.
 * - One deadline covers the lookup, the connection and the answer.
 * - What comes back is thrown away. At most MAX_ANSWER_BYTES are read,
 *   and nothing of it is kept or shown: a person could otherwise read
 *   an inside page through the console.
 *
 * It never throws for what the other side does. The result is a short
 * reason, the status and the time taken.
 */
export const WEBHOOK_TIMEOUT_MS = 5_000
export const MAX_ANSWER_BYTES = 16 * 1024
const MAX_HEADER_BYTES = 8 * 1024

export interface WebhookMessage {
  url: string
  headers: Record<string, string>
  body: string
}

export interface SendResult {
  outcome: WebhookOutcome
  /** Null when no answer came. */
  statusCode: number | null
  durationMs: number
}

/** What tests swap. The app never passes any of it. */
export interface SendOptions {
  timeoutMs?: number
  /** Every address of a name. */
  resolve?: (hostname: string) => Promise<string[]>
  isAllowed?: (address: string) => boolean
  request?: typeof httpsRequest
}

/** Why a call stopped, when there is no status to say it. */
class NotSentError extends Error {
  override name = 'NotSentError'
  constructor(readonly outcome: WebhookOutcome) {
    super(`The webhook was not sent: ${outcome}`)
  }
}

const everyAddress = async (hostname: string) =>
  (await lookup(hostname, { all: true, verbatim: true })).map(
    ({ address }) => address
  )

/**
 * The address to connect to. A host that is an address already, in any
 * spelling the URL parser reads, is checked as it is: Node connects to
 * one without asking `lookup`.
 */
async function checkedAddress(
  hostname: string,
  options: Required<Pick<SendOptions, 'resolve' | 'isAllowed'>>
): Promise<string> {
  // The URL parser keeps the brackets of an IPv6 host
  const host = hostname.replace(/^\[(.*)\]$/, '$1')
  const addresses =
    isIP(host) !== 0
      ? [host]
      : await options.resolve(host).catch(() => {
          throw new NotSentError('name_not_found')
        })
  if (addresses.length === 0) throw new NotSentError('name_not_found')
  if (!addresses.every(options.isAllowed)) {
    throw new NotSentError('address_refused')
  }
  return addresses[0]
}

const outcomeOfStatus = (status: number): WebhookOutcome =>
  status >= 200 && status < 300
    ? 'delivered'
    : status >= 300 && status < 400
      ? 'redirect'
      : 'http_status'

/** A status code as HTTP has them. A server can still send another. */
const isHttpStatus = (status: number) => status >= 100 && status <= 599

const TLS_CODES =
  /^(ERR_TLS|ERR_SSL|EPROTO|CERT_|UNABLE_TO_|SELF_SIGNED|DEPTH_ZERO|HOSTNAME_MISMATCH|INVALID_CA|PATH_LENGTH)/

function outcomeOfError(error: unknown): WebhookOutcome {
  if (error instanceof NotSentError) return error.outcome
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && TLS_CODES.test(code) ? 'tls' : 'connection'
}

/** Sends the message to `address`, and resolves with the status. */
function call(
  message: WebhookMessage,
  url: URL,
  address: string,
  request: typeof httpsRequest,
  signal: AbortSignal
): Promise<number> {
  const body = Buffer.from(message.body)
  const family = isIP(address)
  // Node asks for one address or for all of them. Either way the answer
  // is the address that was checked.
  const pinned = ((_name: string, options: { all?: boolean }, done: unknown) =>
    options.all
      ? (done as (error: null, all: object[]) => void)(null, [
          { address, family },
        ])
      : (done as (error: null, one: string, family: number) => void)(
          null,
          address,
          family
        )) as RequestOptions['lookup']

  return new Promise((resolve, reject) => {
    // Once the status is here the answer is known, however the rest of
    // it ends: whole, cut off by them, or cut off by the deadline
    let status: number | null = null
    const outgoing = request(
      {
        method: 'POST',
        hostname: url.hostname.replace(/^\[(.*)\]$/, '$1'),
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        headers: {
          ...message.headers,
          host: url.host,
          'content-length': body.length,
        },
        lookup: pinned,
        family,
        // A connection of its own: never one that was opened before to
        // an address nobody checked this time
        agent: false,
        maxHeaderSize: MAX_HEADER_BYTES,
        signal,
      },
      (answer) => {
        const known = answer.statusCode ?? 0
        status = known
        let read = 0
        const finish = () => {
          answer.destroy()
          resolve(known)
        }
        // Read so the other side can finish, up to a cap, and dropped
        answer.on('data', (chunk: Buffer) => {
          read += chunk.length
          if (read >= MAX_ANSWER_BYTES) finish()
        })
        answer.on('end', finish)
        answer.on('error', finish)
        answer.on('close', finish)
      }
    )
    outgoing.on('error', (error) =>
      status === null ? reject(error) : resolve(status)
    )
    outgoing.end(body)
  })
}

/** Sends one webhook, and says in short how it went. */
export async function sendWebhook(
  message: WebhookMessage,
  options: SendOptions = {}
): Promise<SendResult> {
  const started = performance.now()
  const result = (outcome: WebhookOutcome, statusCode: number | null) => ({
    outcome,
    statusCode,
    durationMs: Math.round(performance.now() - started),
  })

  const checked = checkWebhookUrl(message.url)
  if (!checked.ok) return result('url_refused', null)
  const url = new URL(checked.url)

  const deadline = new AbortController()
  const timer = setTimeout(
    () => deadline.abort(),
    options.timeoutMs ?? WEBHOOK_TIMEOUT_MS
  )
  // A lookup cannot be stopped, only left behind
  const expired = new Promise<never>((_, reject) => {
    deadline.signal.addEventListener('abort', () =>
      reject(new NotSentError('timeout'))
    )
  })
  expired.catch(() => {})

  try {
    const address = await Promise.race([
      checkedAddress(url.hostname, {
        resolve: options.resolve ?? everyAddress,
        isAllowed: options.isAllowed ?? isPublicAddress,
      }),
      expired,
    ])
    const status = await call(
      message,
      url,
      address,
      options.request ?? httpsRequest,
      deadline.signal
    )
    // An answer with a status HTTP does not have is still a failure,
    // with no code to keep: a try stores 100 to 599 and nothing else
    return result(outcomeOfStatus(status), isHttpStatus(status) ? status : null)
  } catch (error) {
    return result(
      deadline.signal.aborted ? 'timeout' : outcomeOfError(error),
      null
    )
  } finally {
    clearTimeout(timer)
  }
}
