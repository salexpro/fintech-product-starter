import 'server-only'

import {
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

import { and, eq } from 'drizzle-orm'

import { DEMO_JOURNEY_CODES, type JourneyCheck } from '~domain/demo/journeys'
import { SESSION_COOKIE_PREFIX } from '~lib/auth/session-cookie'
import { siteConfig } from '~lib/site'
import type { Executor, Tx } from '~server/db/client'
import {
  DEMO_JOURNEY_RECORDS,
  demoJourneys,
  type DemoJourneyRecord,
} from '~server/db/schema'
import { authSecret } from '~server/env'
import { ApiProblem } from '~server/http/problem'

import { demoMode } from './mode'

/**
 * Each visitor's tour belongs to their browser (src/domain/demo/journeys.ts).
 *
 * The browser holds its journey in an httpOnly cookie that the server
 * gives it when the demo page signs it in or starts a new customer.
 * The id is 32 random bytes, so nobody reaches another visitor's
 * records by guessing it. The database keeps a hash of it, never the
 * id, so what it holds is no use as a cookie.
 *
 * A browser can be made to hold a cookie the server did not give it:
 * on HTTPS a page of a sibling subdomain can set a cookie for the
 * whole domain, and a person can set any cookie in their own browser.
 * So the cookie holds the id and an HMAC of it, and the server reads
 * only a value it signed. On HTTPS its name has the __Host- prefix,
 * which a browser keeps only when this host set it, Secure, on the
 * path /, with no Domain.
 *
 * Everything here is asked in demo mode only: outside it the cookie is
 * never read or set, and the table is never written or read.
 */

/** The cookie's name, before the __Host- prefix it has on HTTPS. */
const COOKIE_NAME = `${SESSION_COOKIE_PREFIX}.demo_journey`

/** How long the browser keeps it: longer than any session it outlives. */
export const JOURNEY_COOKIE_SECONDS = 7 * 24 * 60 * 60

/** The id, 32 random bytes, and its HMAC, 32 bytes, each in base64url. */
const JOURNEY_VALUE = /^([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/

/**
 * What the key that signs the cookie is derived with, from AUTH_SECRET.
 * A key of its own: a signature made with it is no use anywhere else,
 * and nothing else signed with AUTH_SECRET passes for one.
 */
const SIGNING_KEY_LABEL = 'acme demo journey cookie'

/**
 * Whether the site is served over HTTPS. The cookie is Secure there, as
 * Better Auth makes the session's from the same address, and plain on
 * a local run over HTTP, where a browser would drop a Secure one.
 */
function onHttps(): boolean {
  return new URL(siteConfig.url).protocol === 'https:'
}

/** The name the journey is read and written under on this site. */
export function journeyCookieName(): string {
  return onHttps() ? `__Host-${COOKIE_NAME}` : COOKIE_NAME
}

/** A new journey id, for a browser that has none. */
export function newJourneyId(): string {
  return randomBytes(32).toString('base64url')
}

/** The HMAC of a journey id, under the key derived for the cookie. */
function signatureOf(id: string): string {
  const key = Buffer.from(
    hkdfSync('sha256', authSecret(), '', SIGNING_KEY_LABEL, 32)
  )
  return createHmac('sha256', key).update(id).digest('base64url')
}

/** What the cookie holds for this journey: its id and the id's HMAC. */
export function journeyCookieValue(id: string): string {
  return `${id}.${signatureOf(id)}`
}

/** The journeys of browsers that get theirs with the answer to a request. */
const given = new WeakMap<object, string>()

/**
 * The journey of the request's browser, or a new one for a browser that
 * holds none. The caller sends it back with the answer (journeyCookie).
 * Until then it counts as held, so what the request makes is recorded
 * under it, as what the browser makes later is.
 */
export function giveJourney(request: Request): string {
  const id = journeyIdOf(request) ?? newJourneyId()
  given.set(request, id)
  return id
}

/**
 * The journey id the request's browser holds, or null when it holds
 * none, or a value the server did not sign: of another shape, with no
 * signature, or with one that does not match.
 */
export function journeyIdOf(request: {
  headers: Pick<Headers, 'get'>
}): string | null {
  const answered = given.get(request)
  if (answered) return answered
  const name = journeyCookieName()
  for (const pair of (request.headers.get('cookie') ?? '').split(';')) {
    const at = pair.indexOf('=')
    if (at === -1 || pair.slice(0, at).trim() !== name) continue
    const match = JOURNEY_VALUE.exec(pair.slice(at + 1).trim())
    if (!match) continue
    const [, id, signature] = match
    // The same length, so the comparison takes the same time whatever
    // the signature holds
    if (timingSafeEqual(Buffer.from(signature), Buffer.from(signatureOf(id)))) {
      return id
    }
  }
  return null
}

/** The Set-Cookie value that gives the browser this journey. */
export function journeyCookie(id: string): string {
  return [
    `${journeyCookieName()}=${journeyCookieValue(id)}`,
    'Path=/',
    `Max-Age=${JOURNEY_COOKIE_SECONDS}`,
    'HttpOnly',
    'SameSite=Lax',
    ...(onHttps() ? ['Secure'] : []),
  ].join('; ')
}

/** What the table keeps of a journey id. */
export function journeyHash(id: string): string {
  return createHash('sha256').update(id).digest('base64url')
}

/**
 * The journey of the caller, as the gates compare it: null outside demo
 * mode, where nothing is compared, and otherwise the hash of their
 * browser's journey, or null within when it holds none.
 */
export interface JourneyCaller {
  journey: string | null
}

/** The caller of a request, for the journey rule. Demo mode only. */
export function journeyCallerOf(
  request: { headers: Pick<Headers, 'get'> },
  demo: boolean = demoMode()
): JourneyCaller | null {
  if (!demo) return null
  const id = journeyIdOf(request)
  return { journey: id === null ? null : journeyHash(id) }
}

/** A record a customer write makes, by its type and id. */
export interface JourneyRecord {
  type: DemoJourneyRecord
  id: string
}

/**
 * The record a write route answered with, when it is a kind a customer
 * write makes, or null for any other.
 */
export function journeyRecordOf(resource: {
  type: string
  id: string
}): JourneyRecord | null {
  return (DEMO_JOURNEY_RECORDS as readonly string[]).includes(resource.type)
    ? { type: resource.type as DemoJourneyRecord, id: resource.id }
    : null
}

/**
 * Records that the request's browser made this record, in the write's
 * own transaction. A browser with no journey records nothing, and the
 * record then stays open to every visitor, as the world's are.
 */
export async function recordJourney(
  tx: Tx,
  request: Request,
  record: JourneyRecord
): Promise<void> {
  const id = journeyIdOf(request)
  if (id === null) return
  await tx
    .insert(demoJourneys)
    .values({
      recordType: record.type,
      recordId: record.id,
      journey: journeyHash(id),
    })
    .onConflictDoNothing()
}

/**
 * What the gate compares for this caller and this record: nothing for a
 * caller outside demo mode, and otherwise the record's journey, or null
 * when it has none, with the caller's.
 */
export async function journeyCheckOf(
  db: Executor,
  caller: JourneyCaller | null | undefined,
  record: { type: string; id: string }
): Promise<JourneyCheck | undefined> {
  if (!caller) return undefined
  const [row] = await db
    .select({ journey: demoJourneys.journey })
    .from(demoJourneys)
    .where(
      and(
        eq(demoJourneys.recordType, record.type as DemoJourneyRecord),
        eq(demoJourneys.recordId, record.id)
      )
    )
  return { record: row?.journey ?? null, caller: caller.journey }
}

/** The refusal of an ops action on a record of another visitor's tour. */
export function otherTourProblem(message: string): ApiProblem {
  return new ApiProblem({
    status: 403,
    code: DEMO_JOURNEY_CODES.other_tour,
    detail: message,
  })
}
