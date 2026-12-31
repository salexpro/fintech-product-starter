'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { SearchX } from 'lucide-react'
import { useEffect } from 'react'

import {
  AmountDisplay,
  Button,
  Card,
  CardTitle,
  cardVariants,
  cn,
  ContentState,
  InfoList,
  InfoRow,
  Skeleton,
  Timeline,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { Columns } from '~components/app/Columns'
import { stepTime, When } from '~components/app/When'
import { balancesQueryKey } from '~components/balances/balances-query'
import { portfolioQueryKey } from '~components/balances/portfolio-queries'
import { useEndsHere } from '~components/app/use-ends-here'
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
import { TransferIcon } from './transfer-row'
import { transferSteps } from './transfer-steps'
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
function Explanation({
  transfer,
  waits,
}: {
  transfer: ApiTransfer
  /** It goes out later, because of a recovery. */
  waits: boolean
}) {
  const { kind, rail, state, failureCode } = transfer
  if (waits) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-body-sm text-fg-muted">
          You got back into your account a short while ago. To keep your money
          safe, this payment waits, and then goes out by itself. If you did not
          ask for it, tell us before then.
        </p>
        <Button asChild variant="outline" size="sm">
          <a href={ACTION_HREF.contact_support.withdrawal}>
            {FAILURE_ACTION_LABELS.contact_support.withdrawal}
          </a>
        </Button>
      </div>
    )
  }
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

/** How long a transfer usually takes, from the page that knows. */
export interface UsualTime {
  seconds: number
  /** The same as people read it: "Within half a minute". */
  words: string
}

/** This much past its usual time, a transfer is no longer on time. */
const LATE_AFTER = 3

/**
 * When the money is there: the moment it was, or while it is on its way
 * how long it usually takes. One that is past its time says that. One in
 * review has no time to promise.
 */
function Arrival({
  transfer,
  waitsUntil,
  usual,
  now,
}: {
  transfer: ApiTransfer
  /** Before when it does not go out. */
  waitsUntil: string | null
  usual: UsualTime | null
  /** When the server was last asked. */
  now: number
}) {
  const { kind, state, createdAt, completedAt } = transfer
  if (waitsUntil) {
    return (
      <InfoRow
        label="Goes out after"
        value={<When at={waitsUntil} withTime />}
      />
    )
  }
  if (state === 'completed' && completedAt) {
    return (
      <InfoRow
        label={kind === 'deposit' ? 'Arrived' : 'Sent'}
        value={<When at={completedAt} withTime />}
      />
    )
  }
  if (state !== 'processing' || usual === null) return null
  const waited = (now - Date.parse(createdAt)) / 1000
  const isLate = waited > (usual.seconds + 10) * LATE_AFTER
  return (
    <InfoRow
      label={kind === 'deposit' ? 'Should arrive' : 'Should be sent'}
      value={isLate ? 'Later than usual' : usual.words}
    />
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
 * One transfer as its customer sees it: the amount, the state and what it
 * means, when it should be there, and the steps, the one still to come
 * included.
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
export function TransferStatusView({
  transferId,
  usual = null,
}: {
  transferId: string
  /** Null when nobody has said how long such a transfer takes. */
  usual?: UsualTime | null
}) {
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
  const waitsUntil = query.data?.waitsUntil ?? null
  const final = transfer?.final ?? false
  // An id that names no transfer of this customer: trying again will
  // not change that, so the page says so and offers the list instead
  const notFound =
    query.data === undefined &&
    isApiError(query.error) &&
    query.error.status === 404

  useEndsHere(transfer?.final)
  useEffect(() => {
    if (!final) return
    void queryClient.invalidateQueries({ queryKey: balancesQueryKey })
    void queryClient.invalidateQueries({ queryKey: portfolioQueryKey })
  }, [final, queryClient])

  const status = query.isPending
    ? 'loading'
    : notFound
      ? 'empty'
      : showsLoadError(query)
        ? 'error'
        : 'ready'

  return (
    <ContentState
      status={status}
      className={cn(
        (status === 'empty' || status === 'error') &&
          cardVariants({ padding: 'none' })
      )}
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
        <Columns
          aside={
            <Card padding="none" className="gap-4 p-4 sm:p-6">
              <CardTitle as="h2">Steps</CardTitle>
              <Timeline
                steps={transferSteps(transfer, query.data.timeline)}
                formatTime={stepTime}
              />
            </Card>
          }
        >
          <Card padding="none" className="gap-4 p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-4">
                <TransferIcon kind={transfer.kind} />
                <AmountDisplay
                  value={transfer.amount}
                  {...displayOfAsset(transfer.asset.code, transfer.asset.scale)}
                  size="xl"
                  className="text-fg"
                />
              </div>
              <TransferStatusPill state={transfer.state} />
            </div>
            <div aria-live="polite">
              <Explanation transfer={transfer} waits={waitsUntil !== null} />
            </div>
            <InfoList className="border-t border-border pt-4">
              {transfer.fundingSource && (
                <InfoRow
                  label={transfer.kind === 'deposit' ? 'From' : 'To'}
                  value={describeFundingSource(transfer.fundingSource)}
                />
              )}
              {transfer.destination && (
                <InfoRow
                  label="To"
                  value={
                    // The whole address, so a person can check every
                    // character of where the money went
                    <span className="flex flex-col items-end gap-1">
                      <span>{transfer.destination.label}</span>
                      <span className="font-mono text-caption [overflow-wrap:anywhere] text-fg-muted">
                        {transfer.destination.address}
                      </span>
                    </span>
                  }
                />
              )}
              <InfoRow
                label="Asked for"
                value={<When at={transfer.createdAt} withTime />}
              />
              <Arrival
                transfer={transfer}
                waitsUntil={waitsUntil}
                usual={usual}
                now={query.dataUpdatedAt}
              />
            </InfoList>
            {query.isError && <StaleNotice />}
          </Card>
        </Columns>
      )}
    </ContentState>
  )
}
