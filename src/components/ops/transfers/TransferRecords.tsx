'use client'

import {
  AmountDisplay,
  Badge,
  DataTable,
  Typography,
  type DataTableColumn,
} from '@acme/ui'
import { amountDisplayOf, formatTime } from '~components/ops/holds/holds-query'

import type {
  LedgerPosting,
  OpsTransfer,
  TransferOutboxEvent,
} from './transfers-query'
import { Code } from '~components/ops/Code'
import { RowLink } from '~components/ops/orders/record-parts'

/**
 * The records behind a transfer, for the detail screen: its journals
 * and its outbox events. Each is a table that turns into cards on a
 * phone. A role that may not read one sees a line that says so instead.
 * The audit trail is the console's own (src/components/ops/AuditTrail.tsx).
 */

type Entry = LedgerPosting['entries'][number]

const amountOf = (entry: Entry) => (
  <AmountDisplay value={entry.amount} {...amountDisplayOf(entry.asset)} />
)

const ENTRY_COLUMNS: DataTableColumn<Entry>[] = [
  {
    id: 'account',
    header: 'Account',
    cell: (entry) =>
      entry.account.customerId ? 'The customer' : entry.account.name,
  },
  { id: 'bucket', header: 'Bucket', cell: (entry) => entry.bucket.name },
  {
    id: 'debit',
    header: 'Debit',
    numeric: true,
    cell: (entry) => (entry.side === 'debit' ? amountOf(entry) : ''),
  },
  {
    id: 'credit',
    header: 'Credit',
    numeric: true,
    cell: (entry) => (entry.side === 'credit' ? amountOf(entry) : ''),
  },
]

/** A journal kind in words: `deposit.settled.reverted` as "Deposit settled, undone". */
export function journalKindWords(kind: string): string {
  const reverted = kind.endsWith('.reverted')
  const base = (reverted ? kind.slice(0, -'.reverted'.length) : kind)
    .replace(/[._]+/g, ' ')
    .trim()
  const words = base.charAt(0).toUpperCase() + base.slice(1)
  return reverted ? `${words}, undone` : words
}

/** The journals of the transfer, each with its lines. */
export function TransferPostings({
  postings,
}: {
  postings: OpsTransfer['postings']
}) {
  if (postings === null) {
    return (
      <Typography variant="body-sm" tone="muted">
        Your role does not read the ledger.
      </Typography>
    )
  }
  if (postings.length === 0) {
    return (
      <Typography variant="body-sm" tone="muted">
        Nothing was posted for this transfer.
      </Typography>
    )
  }
  return (
    <div className="flex flex-col gap-6">
      {postings.map((posting) => (
        <section key={posting.id} className="flex flex-col gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <Typography variant="label" as="h3">
              {journalKindWords(posting.kind)}
            </Typography>
            <Typography variant="caption" tone="muted">
              {formatTime(posting.postedAt)}
              {posting.reversesJournalId ? '. Undoes an earlier journal.' : ''}
            </Typography>
          </div>
          <div className="overflow-hidden rounded-control border border-border">
            <DataTable
              columns={ENTRY_COLUMNS}
              rows={posting.entries}
              rowKey={(entry) =>
                `${entry.account.code}:${entry.bucket.code}:${entry.asset}:${entry.side}`
              }
              caption={`The lines of ${journalKindWords(posting.kind).toLowerCase()}`}
              empty={{ title: 'No lines' }}
              minHeight="auto"
            />
          </div>
        </section>
      ))}
    </div>
  )
}

const STATUS_TONES = {
  pending: 'info',
  processing: 'info',
  done: 'success',
  dead: 'danger',
} as const satisfies Record<TransferOutboxEvent['status'], string>

const EVENT_COLUMNS: DataTableColumn<TransferOutboxEvent>[] = [
  {
    id: 'type',
    header: 'Event',
    cell: (event) => <Code>{event.type}</Code>,
  },
  {
    id: 'status',
    header: 'Status',
    cell: (event) => (
      <Badge tone={STATUS_TONES[event.status]} size="sm">
        {event.status}
      </Badge>
    ),
  },
  {
    id: 'attempts',
    header: 'Attempts',
    numeric: true,
    cell: (event) => String(event.attempts),
  },
  {
    id: 'error',
    header: 'Last error',
    cell: (event) => event.lastError ?? 'None',
  },
  {
    id: 'at',
    header: 'Appended',
    numeric: true,
    cell: (event) => formatTime(event.createdAt),
  },
]

/** The outbox events of the transfer, for a role that reads the outbox. */
export function TransferEvents({ events }: { events: OpsTransfer['events'] }) {
  if (events === null) {
    return (
      <Typography variant="body-sm" tone="muted">
        Your role does not read the outbox.
      </Typography>
    )
  }
  return (
    <div className="flex flex-col gap-3">
      <DataTable
        columns={EVENT_COLUMNS}
        rows={events}
        rowKey={(event) => event.id}
        // Its payload, its error and the way to requeue it are in the outbox
        rowHref={(event) => `/ops/outbox/${event.id}`}
        linkAs={RowLink}
        caption="The outbox events of this transfer, in the order they were appended"
        empty={{ title: 'No events' }}
        minHeight="auto"
      />
      {events.some((event) => event.status === 'dead') && (
        <Typography variant="body-sm" tone="muted">
          A dead event holds back the ones after it. Its page in the outbox says
          what went wrong, and an ops admin can requeue it there.
        </Typography>
      )}
    </div>
  )
}
