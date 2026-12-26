'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'

import {
  Card,
  CardTitle,
  ContentState,
  DataTable,
  Skeleton,
  StatusPill,
  Typography,
  type DataTableColumn,
} from '@acme/ui'
import { RowLink } from '~components/ops/list-parts'
import { Code } from '~components/ops/Code'
import { Section } from '~components/ops/orders/record-parts'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { ProofList, Usd } from './parts'
import {
  BREAK_PILLS,
  dayLine,
  dayPill,
  formatDay,
  formatUtc,
  LINE_KIND_LABELS,
  movementLabel,
  statementQueryOptions,
  type ReconBreakSummary,
  type ReconStatement,
} from './recon-query'

const LINK =
  'rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

type Line = ReconStatement['lines'][number]
type Waiting = ReconStatement['waiting'][number]

const breakColumns: DataTableColumn<ReconBreakSummary>[] = [
  { id: 'type', header: 'What', cell: (row) => row.typeLabel },
  {
    id: 'difference',
    header: 'Difference',
    numeric: true,
    cell: (row) => <Usd value={row.difference} plus />,
  },
  {
    id: 'state',
    header: 'State',
    cell: (row) => {
      const pill = BREAK_PILLS[row.state]
      return <StatusPill status={pill.status} label={pill.label} />
    },
  },
]

const waitingColumns: DataTableColumn<Waiting>[] = [
  {
    id: 'what',
    header: 'What',
    cell: (row) => {
      const href = row.transferId
        ? `/ops/transfers/${row.transferId}`
        : row.orderId
          ? `/ops/orders/${row.orderId}`
          : null
      const label = movementLabel(row.kind)
      return href ? (
        <Link href={href} className={LINK}>
          {label}
        </Link>
      ) : (
        label
      )
    },
  },
  {
    id: 'amount',
    header: 'Amount',
    numeric: true,
    cell: (row) => <Usd value={row.amount} plus />,
  },
  {
    id: 'side',
    header: 'Booked by',
    cell: (row) =>
      row.side === 'bank' ? 'The bank, not here yet' : 'Us, not the bank yet',
  },
  {
    id: 'from',
    header: 'A break from',
    numeric: true,
    cell: (row) => formatDay(row.breakFrom),
  },
]

const MATCHED_BY = {
  bank_reference: 'By the reference of the bank',
  our_reference: 'By our transfer id',
  broker_fill: 'By the fill of the broker',
  in_and_out: 'Booked in and out again',
  paired_by_person: 'Paired by a person',
} as const satisfies Record<NonNullable<Line['matchedBy']>, string>

const lineColumns: DataTableColumn<Line>[] = [
  {
    id: 'kind',
    header: 'Line',
    cell: (line) => LINE_KIND_LABELS[line.kind],
  },
  {
    id: 'amount',
    header: 'Amount',
    numeric: true,
    cell: (line) => <Usd value={line.amount} plus />,
  },
  {
    id: 'booked',
    header: 'Booked',
    numeric: true,
    cell: (line) => formatUtc(line.bookedAt),
  },
  {
    id: 'match',
    header: 'Matched',
    cell: (line) =>
      line.matchedBy ? (
        line.journalId ? (
          <Link href={`/ops/ledger/${line.journalId}`} className={LINK}>
            {MATCHED_BY[line.matchedBy]}
          </Link>
        ) : (
          MATCHED_BY[line.matchedBy]
        )
      ) : line.breakId ? (
        <Link
          href={`/ops/reconciliation/breaks/${line.breakId}`}
          className={LINK}
        >
          No, see the break
        </Link>
      ) : (
        'Not yet'
      ),
  },
  {
    id: 'reference',
    header: 'Reference of the bank',
    hideOnSmall: true,
    cell: (line) =>
      line.providerReference ? <Code>{line.providerReference}</Code> : 'None',
  },
]

function DayView({ statement }: { statement: ReconStatement }) {
  const pill = dayPill(statement)
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Typography variant="h2" as="h1">
            {formatDay(statement.periodStart)}
          </Typography>
          <StatusPill status={pill.status} label={pill.label} />
        </div>
        <Typography tone="muted">{dayLine(statement)}</Typography>
      </div>

      <Section title="Why the two differ">
        <div className="flex max-w-xl flex-col gap-4">
          <ProofList proof={statement.proof} />
          <Typography variant="body-sm" tone="muted">
            Worked out now, so it changes when a break ends or a missing side
            comes. The day ends at {formatUtc(statement.periodEnd)}, when the
            bank closes it.
          </Typography>
        </div>
      </Section>

      {statement.breaks.length > 0 && (
        <Card padding="none" className="overflow-hidden">
          <CardTitle as="h2" className="px-4 pt-4 pb-2">
            Breaks of this day
          </CardTitle>
          <DataTable
            columns={breakColumns}
            rows={statement.breaks}
            rowKey={(row) => row.id}
            rowHref={(row) => `/ops/reconciliation/breaks/${row.id}`}
            linkAs={RowLink}
            caption="Breaks of this day"
            empty={{ title: 'None' }}
          />
        </Card>
      )}

      {statement.waiting.length > 0 && (
        <Card padding="none" className="overflow-hidden">
          <div className="flex flex-col gap-1 px-4 pt-4 pb-2">
            <CardTitle as="h2">Waiting for the other side</CardTitle>
            <Typography variant="body-sm" tone="muted">
              Only one side has booked these so far. There is nothing to do:
              each one matches by itself, or becomes a break.
            </Typography>
          </div>
          <DataTable
            columns={waitingColumns}
            rows={statement.waiting}
            rowKey={(row) => `${row.side}:${row.at}:${row.kind}:${row.amount}`}
            caption="Waiting for the other side"
            empty={{ title: 'None' }}
          />
        </Card>
      )}

      <Card padding="none" className="overflow-hidden">
        <div className="flex flex-col gap-1 px-4 pt-4 pb-2">
          <CardTitle as="h2">What the bank booked</CardTitle>
          {statement.moreLines && (
            <Typography variant="body-sm" tone="muted">
              The first {statement.lines.length} lines, the ones without a match
              first.
            </Typography>
          )}
        </div>
        <DataTable
          columns={lineColumns}
          rows={statement.lines}
          rowKey={(line) => line.id}
          caption="Lines of the statement, the ones without a match first"
          empty={{
            title: 'No lines to show',
            description: 'The bank booked nothing here on this day.',
          }}
        />
      </Card>
    </div>
  )
}

/** One day of the bank account: why it agrees with the ledger, or not. */
export function DayDetail({ statementId }: { statementId: string }) {
  const statement = useQuery(statementQueryOptions(statementId))
  const missing = isApiError(statement.error) && statement.error.status === 404
  return (
    <div className="flex flex-col gap-4">
      <Link
        href="/ops/reconciliation"
        className={`self-start text-body-sm ${LINK}`}
      >
        All days
      </Link>
      <ContentState
        status={
          statement.isPending
            ? 'loading'
            : showsLoadError(statement)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the day"
        loading={<Skeleton className="h-60 w-full" />}
        error={{
          title: missing ? 'There is no such day' : 'The day did not load',
          description: missing
            ? 'Check the link, or go back to the list.'
            : errorMessage(statement.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void statement.refetch(),
        }}
      >
        {statement.data && <DayView statement={statement.data} />}
      </ContentState>
    </div>
  )
}
