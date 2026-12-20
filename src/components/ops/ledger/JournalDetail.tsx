'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ContentState,
  DataTable,
  InfoList,
  InfoRow,
  Skeleton,
  Typography,
  type DataTableColumn,
  type DataTableLinkProps,
} from '@acme/ui'
import { formatTime } from '~components/ops/holds/holds-query'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { LedgerAmount } from './LedgerAmount'
import { journalQueryOptions, type Journal } from './ledger-query'
import { Code } from '~components/ops/Code'

type Entry = Journal['entries'][number]

const LINK =
  'rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

const SIDE_LABELS = { debit: 'Debit', credit: 'Credit' } as const

const accountHref = (code: string) =>
  `/ops/ledger?account=${encodeURIComponent(code)}`

function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

const entryColumns: DataTableColumn<Entry>[] = [
  {
    id: 'account',
    header: 'Account',
    cell: (entry) => (
      <span className="flex flex-col">
        <span>{entry.account.name}</span>
        <code className="text-caption [overflow-wrap:anywhere] text-fg-muted">
          {entry.account.code}
        </code>
      </span>
    ),
  },
  { id: 'side', header: 'Side', cell: (entry) => SIDE_LABELS[entry.side] },
  { id: 'bucket', header: 'Bucket', cell: (entry) => entry.bucket.name },
  {
    id: 'amount',
    header: 'Amount',
    numeric: true,
    cell: (entry) => <LedgerAmount amount={entry.amount} asset={entry.asset} />,
  },
]

function JournalView({ journal }: { journal: Journal }) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1" className="[overflow-wrap:anywhere]">
          {journal.kind}
        </Typography>
        <Typography tone="muted">
          Posted {formatTime(journal.postedAt)}. A journal is never changed: one
          that was wrong is undone by another.
        </Typography>
      </div>

      <Card>
        <CardHeader>
          <CardTitle as="h2">The journal</CardTitle>
        </CardHeader>
        <CardContent>
          <InfoList>
            <InfoRow
              label="Reference"
              value={
                <Link
                  href={`/ops/ledger?reference=${encodeURIComponent(journal.reference)}`}
                  className={`[overflow-wrap:anywhere] ${LINK}`}
                >
                  {journal.reference}
                </Link>
              }
            />
            {journal.memo && <InfoRow label="Memo" value={journal.memo} />}
            {journal.reversesJournalId && (
              <InfoRow
                label="Undoes"
                value={
                  <Link
                    href={`/ops/ledger/${journal.reversesJournalId}`}
                    className={`[overflow-wrap:anywhere] ${LINK}`}
                  >
                    {journal.reversesJournalId}
                  </Link>
                }
              />
            )}
            <InfoRow
              label="Undone by"
              value={
                journal.reversedBy ? (
                  <Link
                    href={`/ops/ledger/${journal.reversedBy}`}
                    className={`[overflow-wrap:anywhere] ${LINK}`}
                  >
                    {journal.reversedBy}
                  </Link>
                ) : (
                  'Nothing'
                )
              }
            />
            <InfoRow label="Journal id" value={<Code>{journal.id}</Code>} />
          </InfoList>
        </CardContent>
      </Card>

      <Card padding="none" className="overflow-hidden">
        <DataTable
          columns={entryColumns}
          rows={journal.entries}
          rowKey={(entry) =>
            `${entry.account.code}:${entry.asset}:${entry.bucket.code}`
          }
          rowHref={(entry) => accountHref(entry.account.code)}
          linkAs={RowLink}
          caption="Entries, debits first. Each links to the journals of its account."
          showCaption
          empty={{ title: 'No entries' }}
        />
      </Card>
    </div>
  )
}

/**
 * One journal of the ledger: what happened, to which record, and its
 * entries with each account and bucket in words. It only reads.
 */
export function JournalDetail({ journalId }: { journalId: string }) {
  const journal = useQuery(journalQueryOptions(journalId))
  const missing = isApiError(journal.error) && journal.error.status === 404

  return (
    <div className="flex flex-col gap-4">
      <Link href="/ops/ledger" className={`self-start text-body-sm ${LINK}`}>
        The ledger
      </Link>
      <ContentState
        status={
          journal.isPending
            ? 'loading'
            : showsLoadError(journal)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the journal"
        loading={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
        error={{
          title: missing
            ? 'There is no such journal'
            : 'The journal did not load',
          description: missing
            ? 'Check the link, or go back to the ledger.'
            : errorMessage(journal.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void journal.refetch(),
        }}
      >
        {journal.data && <JournalView journal={journal.data} />}
      </ContentState>
    </div>
  )
}
