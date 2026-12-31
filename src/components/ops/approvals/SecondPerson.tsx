'use client'

import { AppLink as Link } from '~components/app/AppLink'
import { formatTime } from '~components/ops/format'
import { Notice } from '~components/ops/record/parts'
import { TEXT_LINK } from '~components/ops/text-link'
import type { GateAnswer } from '~domain/ops/gate'

import type { RecordApproval } from './approvals-query'

/**
 * What the page of a record says and does when its action needs a second
 * person. The person asks here and nothing is done, so no word on the
 * page may say that it was.
 */

/** Said once the server has filed the request. */
export const ASKED =
  'Asked. Nothing has changed yet: it waits for a second person to approve it.'

/** For a confirm dialog, after what the action would do. */
export const ASK_LINE =
  'This only asks. Nothing happens until someone else approves it.'

/** The gate of an action, closed while a request for it waits. */
export function gateWhileAsked<Answer extends GateAnswer>(
  gate: Answer,
  approval: RecordApproval
): Answer | GateAnswer {
  return gate.allowed && approval.needed && approval.pending
    ? {
        allowed: false,
        reason: 'APPROVAL_PENDING',
        message: 'A request waits for a second person.',
      }
    : gate
}

/** What to say when the server filed a request instead of acting. */
export const sayingAsked = (answer: {
  approval: RecordApproval
}): string | undefined =>
  answer.approval.needed && answer.approval.pending ? ASKED : undefined

/** One notice above the buttons: that two people decide and why, or who asked. */
export function SecondPersonNotice({
  approval,
  what,
}: {
  approval: RecordApproval
  /** What needs two people: "Releasing this hold". */
  what: string
}) {
  const { needed, because, pending } = approval
  if (!needed && !pending) return null
  return (
    <Notice>
      {pending ? (
        <>
          {pending.requestedBy.name ?? pending.requestedBy.id} asked for a
          second person. The request waits until {formatTime(pending.expiresAt)}
          .{' '}
          <Link href={`/ops/approvals/${pending.id}`} className={TEXT_LINK}>
            Open the request
          </Link>
        </>
      ) : (
        (because ??
        `${what} takes two people at this amount: one asks, and someone else approves.`)
      )}
    </Notice>
  )
}
