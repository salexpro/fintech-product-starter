import type { ProviderKind } from '../providers/kinds'

/**
 * What a screen shows of an outbox event's last error.
 *
 * The drain stores the chain of causes, root first, for the log and for
 * engineers (src/server/describe-error.ts). Staff read a
 * shorter form: the first line, never a stack frame, and nothing a
 * provider said. A provider's own words can hold an account number or
 * a reason it gave about a person, so a failed provider call becomes a
 * plain sentence that names the provider and, when the chain has one,
 * the code of what went wrong. A chain is a provider's when any of its
 * lines names a provider error, not only the first.
 */

/**
 * What a screen shows of an error that is not a provider's, when its
 * words are held back: in the demo, where anyone can be staff, the
 * first line of a database error could name a host or a role.
 */
export const WITHHELD_LAST_ERROR =
  "The work failed. The deployment's log has the error, which the demo does not show."

/** The longest text a screen shows of one error. */
export const MAX_LAST_ERROR_LENGTH = 300

/** Who a provider of each kind is, in a sentence. */
const PROVIDER_WORDS: Record<ProviderKind, string> = {
  kyc: 'the identity checks',
  kyb: 'the business checks',
  screening: 'screening',
  rails: 'the bank',
  custody: 'the custodian',
  issuer: 'the issuer',
  broker: 'the broker',
  marketData: 'market data',
  statements: 'the bank statements',
  travelRule: 'the Travel Rule vendor',
  alerts: 'the channel for alerts',
  email: 'the mail service',
}

/** The codes a chain can carry, in a word or two. */
const CODE_WORDS: Readonly<Record<string, string>> = {
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection reset',
  ETIMEDOUT: 'timeout',
  ENOTFOUND: 'host not found',
  EAI_AGAIN: 'host not found',
  PROVIDER_TIMEOUT: 'timeout',
  PROVIDER_UNAVAILABLE: 'unavailable',
  PROVIDER_REJECTED: 'refused',
  PROVIDER_INVALID_REQUEST: 'request not valid',
  PROVIDER_UNKNOWN: 'unknown error',
}

/** A stack frame: `at fn (file:1:2)` or `at file:1:2`, and all after it. */
const STACK_FRAME = /\s+at\s+(?:\S+\s+)?\(?[^\s()]+:\d+:\d+\)?.*$/

/** The deadline's own words for a provider that did not answer. */
const DEADLINE = /\bThe (\w+) provider did not answer within\b/

const isProviderKind = (value: string): value is ProviderKind =>
  Object.hasOwn(PROVIDER_WORDS, value)

/** The code of the chain in words, if it has one this file knows. */
function codeIn(text: string): string | null {
  if (DEADLINE.test(text)) return CODE_WORDS.PROVIDER_TIMEOUT
  for (const [code, words] of Object.entries(CODE_WORDS)) {
    if (new RegExp(`\\b${code}\\b`).test(text)) return words
  }
  return null
}

const cap = (text: string) =>
  text.length > MAX_LAST_ERROR_LENGTH
    ? `${text.slice(0, MAX_LAST_ERROR_LENGTH - 3)}...`
    : text

/**
 * The last error of an event in words for staff, or null when there is
 * none. Pass the provider the event's handler calls, when it is known,
 * so the sentence can name it. With `withhold`, an error that is not a
 * provider's is WITHHELD_LAST_ERROR instead of its first line.
 */
export function lastErrorInWords(
  text: string | null,
  context: { provider?: ProviderKind; withhold?: boolean } = {}
): string | null {
  if (text === null) return null
  // A provider error anywhere in the chain, on any line, before or after
  // a stack frame, makes the whole of it a failed provider call: what
  // the provider said is never shown, however long the chain is
  if (/\bProviderError\b/.test(text)) {
    const named = DEADLINE.exec(text)?.[1]
    const provider =
      context.provider ?? (named && isProviderKind(named) ? named : undefined)
    const who = provider ? PROVIDER_WORDS[provider] : 'the provider'
    const code = codeIn(text)
    return `The call to ${who} failed${code ? ` (${code})` : ''}.`
  }
  if (context.withhold) return WITHHELD_LAST_ERROR
  const [first] = text.split(/\r?\n/)
  const line = first.replace(STACK_FRAME, '').trim()
  return line === '' ? null : cap(line)
}
