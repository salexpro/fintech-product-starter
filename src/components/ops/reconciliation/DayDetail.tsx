'use client'

import { useQuery } from '@tanstack/react-query'

import {
  AmountDisplay,
  DataTable,
  ShortId,
  StatusPill,
  type DataTableColumn,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { amountDisplayOf } from '~components/ops/format'
import { RowLink } from '~components/ops/list-parts'
import { MUTED, Section } from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'

import { ProofList, usdAmount } from './parts'
import {
  BREAK_PILLS,
  dayLine,
  dayPill,
  formatDay,
  formatUtc,
  formatUtcTime,
  isZero,
  LINE_KIND_LABELS,
  movementLabel,
  statementQueryOptions,
  type ReconBreakSummary,
  type ReconStatement,
} from './recon-query'

/** A link inside a cell of a table. */
const LINK =
  'rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

type Line = ReconStatement['lines'][number]
type Waiting = ReconStatement['waiting'][number]

const breakColumns: DataTableColumn<ReconBreakSummary>[] = [
  { id: 'type', header: 'What', grow: true, cell: (row) => row.typeLabel },
  {
    id: 'difference',
    header: 'Difference',
    amount: (row) => usdAmount(row.difference, 'always'),
  },
  {
    id: 'state',
    header: 'State',
    width: '8rem',
    onSmall: 'aside',
    cell: (row) => <StatusPill quiet {...BREAK_PILLS[row.state]} />,
  },
]

const waitingColumns: DataTableColumn<Waiting>[] = [
  {
    id: 'what',
    header: 'What',
    grow: true,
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
    amount: (row) => usdAmount(row.amount, 'always'),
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
  bank_reference: 'By its reference',
  our_reference: 'By our transfer id',
  broker_fill: "By the broker's fill",
  in_and_out: 'Booked in and out again',
  paired_by_person: 'Paired by a person',
} as const satisfies Record<NonNullable<Line['matchedBy']>, string>

/** How a line found its other side, or the way to the break it became. */
function Match({ line }: { line: Line }) {
  if (line.matchedBy) {
    const words = MATCHED_BY[line.matchedBy]
    return line.journalId ? (
      <Link href={`/ops/ledger/${line.journalId}`} className={LINK}>
        {words}
      </Link>
    ) : (
      words
    )
  }
  return line.breakId ? (
    <Link href={`/ops/reconciliation/breaks/${line.breakId}`} className={LINK}>
      No, see the break
    </Link>
  ) : (
    'Not yet'
  )
}

const lineColumns: DataTableColumn<Line>[] = [
  {
    id: 'kind',
    header: 'Line',
    grow: true,
    cell: (line) => LINE_KIND_LABELS[line.kind],
  },
  {
    id: 'amount',
    header: 'Amount',
    onSmall: 'aside',
    amount: (line) => usdAmount(line.amount, 'always'),
  },
  {
    id: 'booked',
    header: 'Booked, UTC',
    numeric: true,
    onSmall: 'line',
    cell: (line) => formatUtcTime(line.bookedAt),
  },
  { id: 'match', header: 'Matched', cell: (line) => <Match line={line} /> },
  {
    id: 'reference',
    header: 'Reference',
    hideOnSmall: true,
    cell: (line) =>
      line.providerReference && (
        <ShortId value={line.providerReference} label="bank's reference" />
      ),
  },
]

function DayView({ statement }: { statement: ReconStatement }) {
  const { proof } = statement
  return (
    <>
      <RecordHeader
        title={
          <>
            Statement of {formatDay(statement.periodStart)}
            {!isZero(proof.difference) && (
              <>
                ,{' '}
                <AmountDisplay
                  value={proof.difference}
                  {...amountDisplayOf('USD')}
                  sign="never"
                />{' '}
                apart
              </>
            )}
          </>
        }
        status={<StatusPill {...dayPill(statement)} />}
      >
        {dayLine(statement)}
      </RecordHeader>
      <RecordLayout
        aside={
          <Section title="Why the two differ">
            <ProofList proof={proof} />
            <p className={MUTED}>
              Worked out now, so it changes when a break ends or a missing side
              comes. The day ends at {formatUtc(statement.periodEnd)}, when the
              bank closes it.
            </p>
          </Section>
        }
        past={
          <Section
            title="What the bank booked"
            flush
            aside={
              statement.moreLines &&
              `The first ${String(statement.lines.length)} lines`
            }
          >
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
          </Section>
        }
      >
        {statement.breaks.length > 0 && (
          <Section title="Breaks of this day" flush>
            <DataTable
              columns={breakColumns}
              rows={statement.breaks}
              rowKey={(row) => row.id}
              rowHref={(row) => `/ops/reconciliation/breaks/${row.id}`}
              linkAs={RowLink}
              caption="Breaks of this day"
              empty={{ title: 'No breaks' }}
              minHeight={0}
            />
          </Section>
        )}
        {statement.waiting.length > 0 && (
          <Section title="Waiting for the other side" flush>
            <p className={`px-4 pt-3 ${MUTED}`}>
              Only one side has booked these so far. There is nothing to do:
              each one matches by itself, or becomes a break.
            </p>
            <DataTable
              columns={waitingColumns}
              rows={statement.waiting}
              rowKey={(row) =>
                `${row.side}:${row.at}:${row.kind}:${row.amount}`
              }
              caption="Waiting for the other side"
              empty={{ title: 'Nothing waits' }}
              minHeight={0}
            />
          </Section>
        )}
      </RecordLayout>
    </>
  )
}

/** One day of the bank account: why it agrees with the ledger, or not. */
export function DayDetail({ statementId }: { statementId: string }) {
  const statement = useQuery(statementQueryOptions(statementId))
  return (
    <RecordPage
      back={{ href: '/ops/reconciliation', label: 'All days' }}
      noun="day"
      query={statement}
    >
      {(data) => <DayView statement={data} />}
    </RecordPage>
  )
}
