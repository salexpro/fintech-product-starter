'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import Link from 'next/link'
import { useEffect } from 'react'

import {
  AmountDisplay,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  ContentState,
  InfoList,
  InfoRow,
  Skeleton,
  Timeline,
} from '@acme/ui'
import { balancesQueryKey } from '~components/balances/balances-query'
import { displayCopyFor } from '~domain/transfers/display'
import {
  FAILURE_ACTION_LABELS,
  failureCopyFor,
} from '~domain/transfers/failure'
import { describeDestination } from '~domain/transfers/destinations'
import { describeFundingSource } from '~domain/transfers/funding-sources'
import { errorMessage } from '~lib/api/errors'

import { displayOfAsset } from './transfer-form'
import {
  TRANSFER_POLL_MS,
  transferQueryOptions,
  type ApiTransfer,
} from './transfer-queries'
import { TransferStatusPill } from './TransferStatusPill'

/** Where a person goes from a failure: to try again, or to ask. */
const ACTION_HREF = {
  try_again: { deposit: '/app/deposit', withdrawal: '/app/withdraw' },
  contact_support: {
    deposit: 'mailto:support@example.org',
    withdrawal: 'mailto:support@example.org',
  },
} as const

/** The words under the state: what it means, and what to do. */
function Explanation({ transfer }: { transfer: ApiTransfer }) {
  const { kind, rail, state, failureCode } = transfer
  if ((state === 'failed' || state === 'returned') && failureCode) {
    const copy = failureCopyFor({ kind, rail, code: failureCode })
    return (
      <div className="flex flex-col items-start gap-3">
        <div className="flex flex-col gap-1">
          <p className="text-body font-medium text-fg">{copy.title}</p>
          <p className="text-body-sm text-fg-muted">{copy.message}</p>
        </div>
        <Button asChild variant="outline" size="sm">
          {copy.action === 'try_again' ? (
            <Link href={ACTION_HREF.try_again[kind]}>
              {FAILURE_ACTION_LABELS.try_again[kind]}
            </Link>
          ) : (
            <a href={ACTION_HREF.contact_support[kind]}>
              {FAILURE_ACTION_LABELS.contact_support[kind]}
            </a>
          )}
        </Button>
      </div>
    )
  }
  if (state === 'failed' || state === 'returned') return null
  return (
    <p className="text-body-sm text-fg-muted">
      {displayCopyFor({ kind, rail, state })}
    </p>
  )
}

/**
 * One transfer as its customer sees it: the state, the amount, what it
 * means, and the steps so far.
 *
 * Everything on it is what the server sent. While the transfer is not
 * final the page asks again every two seconds, and each ask keeps the
 * transfer moving on the server. Once it is final the asking stops and
 * the balances are read again, because only now has the ledger moved
 * for good.
 */
export function TransferStatusView({ transferId }: { transferId: string }) {
  const queryClient = useQueryClient()
  const query = useQuery({
    ...transferQueryOptions(transferId),
    refetchInterval: (current) =>
      current.state.data?.transfer.final ? false : TRANSFER_POLL_MS,
  })
  const transfer = query.data?.transfer
  const final = transfer?.final ?? false

  useEffect(() => {
    if (final)
      void queryClient.invalidateQueries({ queryKey: balancesQueryKey })
  }, [final, queryClient])

  return (
    <ContentState
      status={query.isPending ? 'loading' : query.isError ? 'error' : 'ready'}
      minHeight="16rem"
      loadingLabel="Loading the transfer"
      loading={
        <Card className="flex flex-col gap-4">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-10 w-56" />
          <Skeleton className="h-24 w-full" />
        </Card>
      }
      error={{
        title: 'This transfer did not load',
        description: errorMessage(
          query.error,
          'Nothing was changed. Try again in a moment.'
        ),
        onRetry: () => void query.refetch(),
      }}
    >
      {transfer && query.data && (
        <div className="flex flex-col gap-4">
          <Card className="flex flex-col gap-5">
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <CardTitle as="h2">
                  {transfer.kind === 'deposit' ? 'Deposit' : 'Withdrawal'}
                </CardTitle>
                <TransferStatusPill state={transfer.state} />
              </div>
              <CardDescription>
                {transfer.kind === 'deposit'
                  ? 'From your bank account to your balance.'
                  : transfer.rail === 'bank'
                    ? 'From your balance to your bank account.'
                    : 'From your balance to an address outside the platform.'}
              </CardDescription>
            </CardHeader>
            <AmountDisplay
              value={transfer.amount}
              {...displayOfAsset(transfer.asset.code, transfer.asset.scale)}
              size="lg"
              className="text-fg"
            />
            <div aria-live="polite">
              <Explanation transfer={transfer} />
            </div>
            {transfer.fundingSource && (
              <InfoList>
                <InfoRow
                  label={transfer.kind === 'deposit' ? 'From' : 'To'}
                  value={describeFundingSource(transfer.fundingSource)}
                />
              </InfoList>
            )}
            {transfer.destination && (
              <InfoList>
                <InfoRow
                  label="To"
                  value={
                    <span title={transfer.destination.address}>
                      {describeDestination(transfer.destination)}
                    </span>
                  }
                />
              </InfoList>
            )}
          </Card>
          <Card className="flex flex-col gap-4">
            <CardHeader>
              <CardTitle as="h2">Steps</CardTitle>
            </CardHeader>
            <Timeline steps={query.data.timeline} />
          </Card>
        </div>
      )}
    </ContentState>
  )
}
