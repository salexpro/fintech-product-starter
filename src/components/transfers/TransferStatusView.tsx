'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { SearchX } from 'lucide-react'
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
import { describeFundingSource } from '~domain/transfers/funding-sources'
import { errorMessage, isApiError } from '~lib/api/errors'
import {
  pollInterval,
  showsLoadError,
  stopOnClientError,
} from '~lib/api/polling'

import { displayOfAsset } from './transfer-form'
import {
  lastChangeOf,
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

/** Said when a check failed and the page shows what it had. */
export function StaleNotice() {
  return (
    <p className="text-caption text-fg-subtle">
      We could not check for news just now. This shows the last we heard, and
      the page tries again by itself.
    </p>
  )
}

/**
 * One transfer as its customer sees it: the state, the amount, what it
 * means, and the steps so far.
 *
 * Everything on it is what the server sent. While the transfer is not
 * final the page asks again, and each ask keeps the transfer moving on
 * the server: every two seconds while it has just moved, and less
 * often the longer it waits, down to once a minute for one in review
 * for days (pollInterval). A 4xx answer stops the asking. Once it is
 * final the asking stops and the balances are read again, because only
 * now has the ledger moved for good.
 *
 * A check that fails leaves the transfer on screen as it was, with a
 * line that says so. The error card is only for a page with nothing to
 * show.
 */
export function TransferStatusView({ transferId }: { transferId: string }) {
  const queryClient = useQueryClient()
  const query = useQuery({
    ...transferQueryOptions(transferId),
    refetchInterval: (current) =>
      stopOnClientError(current.state.error)
        ? false
        : pollInterval({
            isFinal: current.state.data?.transfer.final ?? false,
            lastChangedAt: lastChangeOf(current.state.data),
            now: Date.now(),
          }),
  })
  const transfer = query.data?.transfer
  const final = transfer?.final ?? false
  // An id that names no transfer of this customer: trying again will
  // not change that, so the page says so and offers the list instead
  const notFound =
    query.data === undefined &&
    isApiError(query.error) &&
    query.error.status === 404

  useEffect(() => {
    if (final)
      void queryClient.invalidateQueries({ queryKey: balancesQueryKey })
  }, [final, queryClient])

  return (
    <ContentState
      status={
        query.isPending
          ? 'loading'
          : notFound
            ? 'empty'
            : showsLoadError(query)
              ? 'error'
              : 'ready'
      }
      minHeight="16rem"
      loadingLabel="Loading the transfer"
      loading={
        <Card className="flex flex-col gap-4">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-10 w-56" />
          <Skeleton className="h-24 w-full" />
        </Card>
      }
      empty={{
        icon: <SearchX />,
        title: 'There is no transfer with this id',
        description:
          'The link may be wrong, or the transfer is not one of yours.',
        action: (
          <Button asChild variant="outline" size="sm">
            <Link href="/app/transfers">See your transfers</Link>
          </Button>
        ),
      }}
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
          {query.isError && <StaleNotice />}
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
                    // The whole address, so a person can check every
                    // character of where the money went
                    <span className="flex flex-col items-end gap-0.5">
                      <span>{transfer.destination.label}</span>
                      <span className="font-mono text-caption [overflow-wrap:anywhere] text-fg-muted">
                        {transfer.destination.address}
                      </span>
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
