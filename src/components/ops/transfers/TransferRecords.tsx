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
  AuditTrailEntry,
  LedgerPosting,
  OpsTransfer,
  TransferOutboxEvent,
} from './transfers-query'

/**
 * The records behind a transfer, for the detail screen: its journals,
 * its audit rows and its outbox events. Each is a table that turns into
 * cards on a phone. A role that may not read one sees a line that says
 * so instead.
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
        Your role cannot read the ledger.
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

const actorOf = (entry: AuditTrailEntry) =>
  entry.actor.type === 'system'
    ? 'The system'
    : (entry.actor.name ?? entry.actor.id ?? 'Someone')

const SEVERITY_TONES = {
  info: 'neutral',
  low: 'neutral',
  medium: 'info',
  high: 'warning',
  critical: 'danger',
} as const satisfies Record<AuditTrailEntry['severity'], string>

const AUDIT_COLUMNS: DataTableColumn<AuditTrailEntry>[] = [
  { id: 'at', header: 'When', cell: (entry) => formatTime(entry.at) },
  { id: 'who', header: 'Who', cell: actorOf },
  {
    id: 'action',
    header: 'What',
    cell: (entry) => <code className="break-all">{entry.action}</code>,
  },
  {
    id: 'severity',
    header: 'Severity',
    cell: (entry) => (
      <Badge tone={SEVERITY_TONES[entry.severity]} size="sm">
        {entry.severity}
      </Badge>
    ),
  },
  {
    id: 'changes',
    header: 'Changes',
    cell: (entry) =>
      entry.changes.length === 0
        ? 'None shown'
        : entry.changes
            .map(
              (change) =>
                `${change.label}: ${change.before ?? 'none'} to ${change.after ?? 'none'}`
            )
            .join('. '),
  },
]

/** Who did what to the transfer, for a role that reads the audit log. */
export function TransferAuditTrail({
  trail,
}: {
  trail: OpsTransfer['auditTrail']
}) {
  if (trail === null) {
    return (
      <Typography variant="body-sm" tone="muted">
        Your role cannot read the audit log.
      </Typography>
    )
  }
  return (
    <div className="flex flex-col gap-2">
      {trail.truncated && (
        <Typography variant="body-sm" tone="muted">
          Only the latest rows are shown. The audit log holds the older ones.
        </Typography>
      )}
      <DataTable
        columns={AUDIT_COLUMNS}
        rows={trail.entries}
        rowKey={(entry) => entry.id}
        caption="The audit rows about this transfer, the oldest first"
        empty={{ title: 'No audit rows' }}
        minHeight="auto"
      />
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
    cell: (event) => <code className="break-all">{event.type}</code>,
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
        Your role cannot read the outbox.
      </Typography>
    )
  }
  return (
    <DataTable
      columns={EVENT_COLUMNS}
      rows={events}
      rowKey={(event) => event.id}
      caption="The outbox events of this transfer, in the order they were appended"
      empty={{ title: 'No events' }}
      minHeight="auto"
    />
  )
}
