'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'

import {
  AmountDisplay,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  InfoList,
  InfoRow,
  StatusPill,
  type DataTableLinkProps,
} from '@acme/ui'
import { ASSETS, isAssetCode } from '~domain/money/assets'
import type { components } from '~lib/api/schema.gen'

/**
 * The parts the ops screens of orders and conversions share: times and
 * amounts in words, a section of a detail page, and the journals, the
 * outbox events and the audit trail of one record.
 */

type Posting = components['schemas']['LedgerPosting']
type RecordEvent = components['schemas']['OpsRecordEvent']
type AuditTrail = components['schemas']['AuditTrail']

const dateTime = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/** A time from the API, for people to read. */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return 'None'
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? iso : dateTime.format(at)
}

/**
 * A decimal string without the zeros at its end: "1.500000" is "1.5"
 * and "2.000000" is "2". Text only, so nothing is rounded.
 */
export function trimDecimal(text: string): string {
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text
}

/** How to write an amount of an asset: its symbol and its decimals. */
export function amountDisplayOf(asset: string) {
  if (!isAssetCode(asset)) return { currency: asset, minDecimals: 0 }
  const known = ASSETS[asset]
  return 'symbol' in known
    ? { symbol: known.symbol, ...known.display }
    : { currency: asset, ...known.display }
}

/** An id, in full, that breaks rather than widen a phone screen. */
export function Id({ children }: { children: string }) {
  return <code className="text-body-sm break-all">{children}</code>
}

/** A row link that moves on the client, as the app's other links do. */
export function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

/** Why the sweeper left a record for a person, in a few words. */
export const STUCK_LABELS = {
  polling_ended: 'Polling ended',
  held_back: 'Held back by an event',
} as const

/** One card of a detail page, with its heading. */
export function Section({
  title,
  children,
  className,
}: {
  title: string
  children: ReactNode
  className?: string
}) {
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle as="h2">{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

const muted = 'text-body-sm text-fg-muted'

/**
 * The journals of a record, each with its lines, debits first, or why
 * the caller does not see them.
 */
export function PostingsList({
  postings,
}: {
  postings: readonly Posting[] | null
}) {
  if (postings === null) {
    return <p className={muted}>Your role does not read the ledger.</p>
  }
  if (postings.length === 0) {
    return <p className={muted}>Nothing was posted for it yet.</p>
  }
  return (
    <ol className="flex flex-col gap-4">
      {postings.map((posting) => (
        <li key={posting.id} className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <code className="text-body-sm font-medium break-all">
              {posting.kind}
            </code>
            <span className={muted}>{formatTime(posting.postedAt)}</span>
          </div>
          <ul className="flex flex-col gap-1">
            {posting.entries.map((entry, index) => (
              <li
                key={index}
                className="flex flex-wrap items-baseline justify-between gap-x-3 text-body-sm"
              >
                <span className="[overflow-wrap:anywhere]">
                  {entry.side === 'debit' ? 'Debit' : 'Credit'}{' '}
                  {entry.account.name}, {entry.bucket.name}
                </span>
                <AmountDisplay
                  value={entry.amount}
                  {...amountDisplayOf(entry.asset)}
                />
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ol>
  )
}

const EVENT_PILLS = {
  pending: { status: 'pending', label: 'Pending' },
  processing: { status: 'processing', label: 'Running' },
  done: { status: 'settled', label: 'Done' },
  dead: { status: 'failed', label: 'Dead' },
} as const satisfies Record<
  RecordEvent['status'],
  { status: string; label: string }
>

/**
 * The outbox events of a record, oldest first, with a way to the
 * outbox, or why the caller does not see them.
 */
export function EventsList({
  events,
}: {
  events: readonly RecordEvent[] | null
}) {
  if (events === null) {
    return <p className={muted}>Your role does not read the outbox.</p>
  }
  const dead = events.some((event) => event.status === 'dead')
  return (
    <div className="flex flex-col gap-3">
      {events.length === 0 ? (
        <p className={muted}>It has no outbox events.</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {events.map((event) => (
            <li key={event.eventId} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <code className="text-body-sm break-all">{event.type}</code>
                <StatusPill
                  status={EVENT_PILLS[event.status].status}
                  label={EVENT_PILLS[event.status].label}
                />
              </div>
              <InfoList>
                <InfoRow label="Attempts" numeric value={event.attempts} />
                <InfoRow label="Added" value={formatTime(event.createdAt)} />
                {event.status === 'pending' && (
                  <InfoRow
                    label="Next attempt"
                    value={formatTime(event.nextAttemptAt)}
                  />
                )}
                <InfoRow label="Event" value={<Id>{event.eventId}</Id>} />
              </InfoList>
            </li>
          ))}
        </ol>
      )}
      <p className={muted}>
        {dead
          ? 'A dead event holds back the ones after it. Requeue it from the '
          : 'Payloads and errors are in the '}
        <Link
          href="/ops/outbox"
          className="rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          outbox
        </Link>
        .
      </p>
    </div>
  )
}

/** The audit rows about a record, or why the caller does not see them. */
export function AuditTrailList({ trail }: { trail: AuditTrail | null }) {
  if (trail === null) {
    return <p className={muted}>Your role does not read the audit log.</p>
  }
  if (trail.entries.length === 0) {
    return <p className={muted}>Nothing about it is in the audit log.</p>
  }
  return (
    <div className="flex flex-col gap-3">
      {trail.truncated && (
        <p className={muted}>Only the latest rows are shown.</p>
      )}
      <ol className="flex flex-col gap-4">
        {trail.entries.map((entry) => (
          <li key={entry.id} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <code className="text-body-sm font-medium break-all">
                {entry.action}
              </code>
              <span className={muted}>{formatTime(entry.at)}</span>
            </div>
            <p className={muted}>
              {entry.actor.type === 'system'
                ? 'By the system'
                : `By ${entry.actor.name ?? entry.actor.id ?? 'someone unknown'}`}
              {entry.severity === 'high' || entry.severity === 'critical'
                ? `, ${entry.severity} severity`
                : ''}
              .
            </p>
            {entry.changes.length > 0 && (
              <InfoList>
                {entry.changes.map((change) => (
                  <InfoRow
                    key={change.field}
                    label={change.label}
                    value={
                      <span className="[overflow-wrap:anywhere]">
                        {change.before !== null &&
                        change.before !== change.after
                          ? `${change.before} to ${change.after ?? 'None'}`
                          : (change.after ?? 'None')}
                      </span>
                    }
                  />
                ))}
              </InfoList>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}
