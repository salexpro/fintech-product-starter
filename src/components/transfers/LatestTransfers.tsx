'use client'

import { useQuery } from '@tanstack/react-query'

import { Card, CardTitle } from '@acme/ui'
import { latestTransfersQueryOptions } from '~components/activity/activity-queries'
import { CompactRow } from '~components/activity/CompactRow'
import { AppLink as Link } from '~components/app/AppLink'
import { FailedCard } from '~components/app/FailedCard'
import { showsLoadError } from '~lib/api/polling'

import {
  counterpartyOf,
  TransferAmount,
  TransferIcon,
  transferWord,
} from './transfer-row'
import { transferPill } from './TransferStatusPill'

/** How many stand beside a form. */
const BESIDE_A_FORM = 3

/** The latest transfers beside a form. Nothing before the first. */
export function LatestTransfers() {
  const latest = useQuery(latestTransfersQueryOptions)
  if (showsLoadError(latest)) {
    return <FailedCard title="Latest transfers" query={latest} />
  }
  if (!latest.data || latest.data.transfers.length === 0) return null
  return (
    <Card padding="none" className="overflow-hidden">
      <div className="flex items-baseline justify-between px-4 py-4 sm:px-6">
        <CardTitle as="h2">Latest transfers</CardTitle>
        <Link
          href="/app/transfers"
          // Three letters are a small target: the padding makes it 24 px
          className="-m-1 rounded-sm p-1 text-label text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          All
          <span className="sr-only"> transfers</span>
        </Link>
      </div>
      <ul>
        {latest.data.transfers.slice(0, BESIDE_A_FORM).map((transfer) => (
          <li key={transfer.id}>
            <CompactRow
              href={`/app/transfers/${transfer.id}`}
              icon={<TransferIcon kind={transfer.kind} />}
              title={transferWord(transfer)}
              detail={counterpartyOf(transfer, { short: true })}
              at={transfer.createdAt}
              amount={<TransferAmount transfer={transfer} />}
              standing={
                transfer.state === 'completed'
                  ? null
                  : transferPill(transfer.state)
              }
            />
          </li>
        ))}
      </ul>
    </Card>
  )
}
