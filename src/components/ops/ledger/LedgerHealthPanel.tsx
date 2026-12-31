'use client'

import { useQuery } from '@tanstack/react-query'

import {
  Button,
  Card,
  ContentState,
  DataTable,
  InfoCard,
  Skeleton,
  type DataTableColumn,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { amountDisplayOf } from '~components/ops/format'
import { TEXT_LINK } from '~components/ops/text-link'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { ledgerHealthQueryOptions, type LedgerHealth } from './ledger-query'
import { LedgerAmount } from './LedgerAmount'
import { LedgerComparison } from './LedgerComparison'

type Mismatch = LedgerHealth['balanceMismatches'][number]

const LINK =
  'rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

/** `cached` is what the store of the ledger says: a table, or TigerBeetle. */
const mismatchColumns = (store: string): DataTableColumn<Mismatch>[] => [
  {
    id: 'account',
    header: 'Account',
    cell: (row) => (
      <Link
        href={`/ops/ledger?account=${encodeURIComponent(row.account.code)}`}
        className={`[overflow-wrap:anywhere] ${LINK}`}
      >
        {row.account.code}
      </Link>
    ),
  },
  {
    id: 'bucket',
    header: 'Bucket',
    cell: (row) => `${row.asset}, ${row.bucket.name}`,
  },
  {
    id: 'cached',
    header: store,
    unit: 'ACUSD',
    amount: ({ cached, asset }) => ({
      value: cached,
      ...amountDisplayOf(asset),
    }),
  },
  {
    id: 'entries',
    header: 'In the entries',
    unit: 'ACUSD',
    amount: ({ entries, asset }) => ({
      value: entries,
      ...amountDisplayOf(asset),
    }),
  },
]

/**
 * Whether the ledger agrees with itself, in words: every asset and
 * journal balances, and every balance the cache holds equals its
 * entries. Anything else means a write went around post(), and each
 * list says where to look.
 *
 * With the ledger in TigerBeetle the balances are its own, a request that
 * was lost makes them differ as well, and what to do is said below them.
 */
export function LedgerHealthPanel() {
  const health = useQuery(ledgerHealthQueryOptions())
  const data = health.data

  return (
    <ContentState
      status={
        health.isPending
          ? 'loading'
          : showsLoadError(health)
            ? 'error'
            : 'ready'
      }
      minHeight="5rem"
      loadingLabel="Checking the ledger"
      loading={<Skeleton className="h-36 w-full sm:h-20" />}
      error={{
        title: 'The ledger could not be checked',
        description: errorMessage(health.error, 'Try again in a moment.'),
        onRetry: () => void health.refetch(),
      }}
    >
      {data && (
        <div className="flex flex-col gap-4">
          <InfoCard
            tone={data.balanced ? 'success' : 'danger'}
            title={data.balanced ? 'Balanced' : 'Not balanced'}
            action={
              <Button
                variant="outline"
                size="sm"
                loading={health.isFetching}
                onClick={() => void health.refetch()}
              >
                Check again
              </Button>
            }
          >
            {data.summary}
          </InfoCard>

          {data.tigerBeetle && (
            <LedgerComparison comparison={data.tigerBeetle} />
          )}

          {data.balanceMismatches.length > 0 && (
            <Card padding="none" className="overflow-hidden">
              <DataTable
                columns={mismatchColumns(
                  data.tigerBeetle ? 'In TigerBeetle' : 'In the cache'
                )}
                rows={data.balanceMismatches}
                rowKey={(row) =>
                  `${row.account.code}:${row.asset}:${row.bucket.code}`
                }
                caption={
                  data.tigerBeetle
                    ? 'Balances in TigerBeetle that the entries disagree with'
                    : 'Balances the cache holds that the entries disagree with'
                }
                showCaption
                empty={{ title: 'None' }}
              />
            </Card>
          )}

          {data.assetImbalances.length > 0 && (
            <Card padding="sm">
              <h2 className="text-label text-fg">Assets that do not balance</h2>
              <ul className="text-body-sm text-fg">
                {data.assetImbalances.map((row) => (
                  <li key={row.asset}>
                    Every {row.asset} entry together comes to{' '}
                    <LedgerAmount amount={row.net} asset={row.asset} />, not
                    zero.
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {data.unbalancedJournals.length > 0 && (
            <Card padding="sm">
              <h2 className="text-label text-fg">
                Journals that do not balance
              </h2>
              <ul className="text-body-sm text-fg">
                {data.unbalancedJournals.map((row) => (
                  <li key={`${row.journalId}:${row.asset}`}>
                    <Link
                      href={`/ops/ledger/${row.journalId}`}
                      className={TEXT_LINK}
                    >
                      {row.journalId}
                    </Link>{' '}
                    is off by{' '}
                    <LedgerAmount amount={row.net} asset={row.asset} />.
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </ContentState>
  )
}
