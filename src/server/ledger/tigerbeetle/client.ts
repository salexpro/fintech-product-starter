import 'server-only'

import type {
  Account,
  Client,
  ErrorCodes,
  QueryFilter,
  Transfer,
} from 'tigerbeetle-node'

import { tigerBeetleSettings } from '~server/env'

import { LedgerOutcomeUnknownError, LedgerUnreachableError } from '../errors'

/**
 * The connection to TigerBeetle: one client for each process, shared by
 * every call. The client sends one request at a time and puts the calls
 * that wait for it into the next one, so many small calls at once cost few
 * requests.
 *
 * On its own it waits for an answer for ever. Here a call gives up:
 *
 * - When TigerBeetle has said nothing at all for SILENCE_MS, the client is
 *   closed. So it is when TigerBeetle ended its session. Every call that was
 *   on it is then in the same place: it may have happened or not. Each is
 *   sent once more, on one new client. That is safe because the ids are the
 *   same: what did happen answers `exists`.
 * - When others are answered and this call is not, it gives up alone, after
 *   twice that time. No call takes longer.
 *
 * No other file of the app loads tigerbeetle-node, and this one only on the
 * first call. For the names of its flags and statuses import
 * `tigerbeetle-node/dist/bindings.js`, which holds no native code.
 */

/** How long TigerBeetle may say nothing before its client is closed. */
export const SILENCE_MS = 2_000

interface Session {
  client: Client
  /** Calls the client has not answered yet. */
  waiting: number
  /** Settles when the call that found the client idle has been answered. */
  first: Promise<unknown>
  /** When it last answered a call, on the clock of performance.now(). */
  heardAt: number
}

// On globalThis, like the database pools: in development Next.js reloads
// this module, and the client has to outlive that
const store = globalThis as typeof globalThis & {
  __acmeTigerBeetle?: Session
}

async function openSession(): Promise<Session> {
  const { createClient } = await import('tigerbeetle-node')
  // No await from here on, so calls that come together share one client
  if (!store.__acmeTigerBeetle) {
    const { addresses, clusterId } = tigerBeetleSettings()
    store.__acmeTigerBeetle = {
      client: createClient({
        cluster_id: clusterId,
        replica_addresses: addresses,
      }),
      waiting: 0,
      first: Promise.resolve(),
      heardAt: 0,
    }
  }
  return store.__acmeTigerBeetle
}

/** Every call still on the client fails with ERR_CLIENT_CLOSED. */
function close(session: Session) {
  if (store.__acmeTigerBeetle === session) store.__acmeTigerBeetle = undefined
  session.client.destroy()
}

/**
 * Closes the client. An open one keeps a script or a test run from ending.
 * Call it when no call is waiting: one that is would open a new client.
 */
export function closeLedger() {
  if (store.__acmeTigerBeetle) close(store.__acmeTigerBeetle)
}

/** What a client says once it can answer no more calls. */
const OVER: readonly unknown[] = [
  'ERR_CLIENT_CLOSED',
  'ERR_CLIENT_EVICTED',
  'ERR_CLIENT_RELEASE_TOO_LOW',
  'ERR_CLIENT_RELEASE_TOO_HIGH',
] satisfies ErrorCodes[]

const isOver = (error: unknown) =>
  error instanceof Error && 'code' in error && OVER.includes(error.code)

type Send<T> = (client: Client) => Promise<T>

/**
 * Hands a call to the client. One that finds the client idle goes alone,
 * and the others wait here until it is answered.
 *
 * TigerBeetle ends the session of a client that was idle for long. The
 * client (0.18.1) then answers only the call it had sent. Any it had put
 * behind that one hang, and the next one stops the whole process. Kept
 * here, there are none behind it.
 */
function submit<T>(session: Session, send: Send<T>): Promise<T> {
  const idle = session.waiting === 0
  session.waiting += 1
  const answer = (
    idle ? send(session.client) : session.first.then(() => send(session.client))
  ).finally(() => {
    session.waiting -= 1
  })
  if (idle) session.first = answer.catch(() => {})
  return answer
}

/** The answer to a call, or undefined when it gave up alone. */
function answerOf<T>(
  session: Session,
  send: Send<T>,
  giveUpAt: number
): Promise<T | undefined> {
  const sentAt = performance.now()
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout
    const wait = () => {
      const now = performance.now()
      const silence = SILENCE_MS - (now - Math.max(session.heardAt, sentAt))
      if (silence <= 0) return close(session)
      if (now >= giveUpAt) return resolve(undefined)
      timer = setTimeout(wait, Math.min(silence, giveUpAt - now))
    }
    wait()
    submit(session, send)
      .then((answer) => {
        session.heardAt = performance.now()
        resolve(answer)
      }, reject)
      .finally(() => clearTimeout(timer))
  })
}

async function call<T>(
  NoAnswer: typeof LedgerUnreachableError | typeof LedgerOutcomeUnknownError,
  send: Send<T>
): Promise<T> {
  const giveUpAt = performance.now() + 2 * SILENCE_MS
  let cause: unknown
  for (let sent = 0; sent < 2; sent++) {
    const session = store.__acmeTigerBeetle ?? (await openSession())
    try {
      const answer = await answerOf(session, send, giveUpAt)
      if (answer !== undefined) return answer
      break
    } catch (error) {
      if (!isOver(error)) throw error
      cause = error
      close(session)
    }
  }
  throw new NoAnswer({ cause })
}

/**
 * TigerBeetle's own calls, with the limits above. A read that gets no
 * answer throws LedgerUnreachableError, a write LedgerOutcomeUnknownError.
 * A call too large for one request throws the client's RequestError.
 */
export const tigerBeetle = {
  createAccounts: (batch: Account[]) =>
    call(LedgerOutcomeUnknownError, (client) => client.createAccounts(batch)),
  createTransfers: (batch: Transfer[]) =>
    call(LedgerOutcomeUnknownError, (client) => client.createTransfers(batch)),
  lookupAccounts: (ids: bigint[]) =>
    call(LedgerUnreachableError, (client) => client.lookupAccounts(ids)),
  lookupTransfers: (ids: bigint[]) =>
    call(LedgerUnreachableError, (client) => client.lookupTransfers(ids)),
  queryAccounts: (filter: QueryFilter) =>
    call(LedgerUnreachableError, (client) => client.queryAccounts(filter)),
  queryTransfers: (filter: QueryFilter) =>
    call(LedgerUnreachableError, (client) => client.queryTransfers(filter)),
}
