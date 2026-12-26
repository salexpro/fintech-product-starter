import 'server-only'

import { eq } from 'drizzle-orm'

import { RECOVERY_EVENTS, type CodesMade } from '~domain/recovery/events'
import {
  newCodesMail,
  passwordLinkMail,
  recoveryMail,
} from '~domain/recovery/mails'
import { PASSWORD_REQUEST_HOURS } from '~domain/recovery/recovery'
import { NEW_PASSWORD_PATH } from '~lib/auth/paths'
import { siteConfig } from '~lib/site'
import { writeAudit } from '~server/audit/write'
import type { Tx } from '~server/db/client'
import { accountRecoveries } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'
import type { HandlerRegistry, OutboxEvent } from '~server/outbox/handlers'
import { emailProvider } from '~server/providers/email'
import { providerKey } from '~server/providers/key'
import { classifyProviderError } from '~server/providers/errors'

/**
 * The mail of the ways back in, from the outbox. So a mail is neither lost
 * with a process that dies, nor sent for something that was rolled back.
 */

/**
 * Sends a mail somebody asked for, or gives up on one that will never go:
 * they can ask again. Throws to try again.
 */
async function sendOrDrop(
  message: Parameters<ReturnType<typeof emailProvider.get>['send']>[0]
): Promise<boolean> {
  try {
    await emailProvider.get().send(message)
    return true
  } catch (error) {
    const { code, retryable } = classifyProviderError(error)
    if (retryable) throw error
    // Without the address: the log is no place for it
    console.warn(
      JSON.stringify({ event: 'email.refused', id: message.id, code })
    )
    return false
  }
}

const MINUTE_MS = 60_000

/**
 * Whether the request an event is about came longer ago than one is answered.
 * A minute less, since the two times are from two clocks.
 */
const hasRunOut = ({ createdAt }: OutboxEvent, now: Date): boolean =>
  now.getTime() - createdAt.getTime() >
  (PASSWORD_REQUEST_HOURS * 60 - 1) * MINUTE_MS

/**
 * `recovery.password_asked`: looks for the person with the address, and
 * sends them a link if there is one.
 *
 * Each try makes a link of its own, which counts at once (makeLink). When a
 * mail went out and nobody heard so, the next try sends a second one, and
 * both links work. With one link for all tries it would have to be kept
 * somewhere until it is sent, for somebody else to find.
 */
export async function onPasswordAsked(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const { auth, now } = getRouteRuntime()
  const { recovery } = auth
  if (!recovery) return
  const requestId = event.aggregateId
  const person = await recovery.password.whoAsked(tx, requestId, now())
  // It was tried before and has run out: no mail went out in all that time. So
  // it fails until its event is dead and staff are told, however far apart the
  // runs are. Before that, nobody has the address, whatever stopped the last try
  if (!person && event.attempt > 1 && hasRunOut(event, now())) {
    throw new Error('The request ran out before a mail could go out')
  }
  if (person) {
    const { userId } = person
    const request = { userId, requestId }
    const link = await recovery.password.makeLink(tx, request, now())
    if (link) {
      const url = new URL(NEW_PASSWORD_PATH, siteConfig.url)
      // After the #, which a browser sends to nobody: not to the server, so
      // it is in no log, and not to a page that is opened from this one
      url.hash = link.token
      const isSent = await sendOrDrop({
        id: providerKey('password-link', link.id),
        to: person.email,
        ...passwordLinkMail({
          brand: siteConfig.brand,
          link: url.href,
          hasSecondFactor: person.hasSecondFactor,
        }),
      })
      if (isSent) {
        await writeAudit(tx, {
          actor: { type: 'system' },
          action: 'auth.password_link.sent',
          entity: { type: 'user', id: userId },
          severity: 'low',
          trigger: 'system',
          after: { linkId: link.id },
        })
      }
    }
  }
  await recovery.password.endRequest(tx, requestId)
}

/**
 * `recovery.recorded`: tells the owner of an account that somebody got back
 * into it, at the address they had then.
 *
 * It is never dropped, whatever the mail service says. The owner did not ask
 * for it and does not miss it, and the hold runs out all the same. So a
 * refusal fails the event, which ends up dead: staff see it in the console,
 * and the alert goes out.
 */
export async function onRecoveryRecorded(
  tx: Tx,
  event: OutboxEvent
): Promise<void> {
  const [recovery] = await tx
    .select()
    .from(accountRecoveries)
    .where(eq(accountRecoveries.id, event.aggregateId))
  if (!recovery) return
  const { userId } = recovery
  const { auth } = getRouteRuntime()
  const codes = await auth.recovery?.backupCodes.of(tx, userId)
  const passkeys = await auth.passkeys?.list(tx, userId)
  await emailProvider.get().send({
    id: providerKey('recovery', recovery.id),
    to: recovery.email,
    ...recoveryMail({
      brand: siteConfig.brand,
      ...recovery,
      others: {
        passkeys: Boolean(passkeys?.length),
        backupCodes: Boolean(codes?.left),
      },
    }),
  })
}

/**
 * `recovery.codes_made`: tells the owner of an account that somebody made new
 * backup codes. Never dropped either, for the same reason.
 */
export async function onCodesMade(tx: Tx, event: OutboxEvent): Promise<void> {
  const { userId, at } = event.payload as CodesMade
  const user = await getRouteRuntime().auth.users.find(tx, userId)
  if (!user) return
  await emailProvider.get().send({
    id: providerKey('backup-codes', event.aggregateId),
    to: user.email,
    ...newCodesMail({ brand: siteConfig.brand, at: new Date(at) }),
  })
}

/** Adds them to a registry, in the lane of what waits on other systems. */
export function registerRecoveryHandlers(
  registry: HandlerRegistry
): HandlerRegistry {
  const lane = { lane: 'deliveries' } as const
  return registry
    .register(RECOVERY_EVENTS.password_asked, onPasswordAsked, lane)
    .register(RECOVERY_EVENTS.recorded, onRecoveryRecorded, lane)
    .register(RECOVERY_EVENTS.codes_made, onCodesMade, lane)
}
