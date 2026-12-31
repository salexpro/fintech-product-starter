import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  shortenId,
  Typography,
  type DataTableColumn,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { formatTime } from '~components/ops/format'
import { journalKindWords } from '~domain/ledger/words'

import type { LedgerHealth } from './ledger-query'

type Comparison = NonNullable<LedgerHealth['tigerBeetle']>
type Difference = Comparison['differences'][number]
type DifferentJournal = Difference['journals'][number]

const TITLES: Record<Difference['type'], string> = {
  only_in_postgres: 'Only in Postgres',
  different_entries: 'Not the same in both',
  only_in_tigerbeetle: 'Only in TigerBeetle',
  orphaned_lock: 'Locked for a lost request',
}

const columnsOf = ({
  type,
}: Difference): DataTableColumn<DifferentJournal>[] => [
  {
    id: 'kind',
    header: 'What was posted',
    grow: true,
    cell: ({ kind }) => <span title={kind}>{journalKindWords(kind)}</span>,
  },
  {
    id: 'reference',
    header: 'Reference',
    cell: ({ reference }) =>
      // A lost request left no record, so there is nothing to look at
      type === 'orphaned_lock' ? (
        <code title={reference}>{shortenId(reference)}</code>
      ) : (
        <Link
          href={`/ops/ledger?reference=${encodeURIComponent(reference)}`}
          className="rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          <code title={reference}>{shortenId(reference)}</code>
        </Link>
      ),
  },
  {
    id: 'found',
    header: 'Found',
    cell: ({ foundAt }) => formatTime(foundAt),
  },
  {
    id: 'state',
    header: 'State',
    cell: ({ isStuck }) => (
      <Badge tone={isStuck ? 'danger' : 'neutral'}>
        {isStuck ? 'Needs a person' : 'Just found'}
      </Badge>
    ),
  },
]

/**
 * With the ledger in TigerBeetle: when it was last compared with the journals
 * in Postgres, and for each way in which the two differ, what happened, what
 * to do, and which journals it is about.
 */
export function LedgerComparison({ comparison }: { comparison: Comparison }) {
  const { comparedAt, differences } = comparison
  return (
    <>
      <Typography variant="body-sm" tone="muted">
        The balances are in TigerBeetle, and the journals below are kept in
        Postgres.{' '}
        {comparedAt
          ? `The two were last compared on ${formatTime(comparedAt)}.`
          : 'The two have not been compared yet.'}
      </Typography>
      {differences.map((difference) => {
        const { type, count, journals, description, whatToDo } = difference
        return (
          <Card key={description} className="overflow-hidden">
            <CardHeader>
              <CardTitle as="h2">
                {TITLES[type]}: {count} {count === 1 ? 'journal' : 'journals'}
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <p className="text-body-sm text-fg">{description}</p>
              <p className="text-body-sm text-fg">
                <strong>What to do.</strong> {whatToDo}
              </p>
              {journals.length < count && (
                <p className="text-body-sm text-fg-muted">
                  Only the oldest are listed.
                </p>
              )}
              <DataTable
                columns={columnsOf(difference)}
                rows={journals}
                rowKey={({ kind, reference }) => `${kind}:${reference}`}
                caption={`Journals: ${TITLES[type]}`}
                empty={{ title: 'None of the oldest' }}
                minHeight={0}
              />
            </CardContent>
          </Card>
        )
      })}
    </>
  )
}
