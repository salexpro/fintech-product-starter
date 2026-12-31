'use client'

import type { ReactNode } from 'react'

import { ContentState, Skeleton, Typography } from '@acme/ui'
import { BackLink } from '~components/app/BackLink'
import { CustomerName } from '~components/ops/list-parts'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

/**
 * The page of one record of the console, the same for all of them: what it is
 * and how much, whose it is and where it stands; then what can be done; then
 * what matters for that decision; and at the end what has happened to it.
 */

/** A query for one record, as useQuery answers it. */
interface RecordQuery<Data> {
  data: Data | undefined
  error: unknown
  isError: boolean
  isPending: boolean
  refetch: () => unknown
}

/** The shape of the page, so nothing jumps when the record comes. */
function Placeholder() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-8 w-2/3 max-w-md" />
        <Skeleton className="h-5 w-full max-w-xl" />
      </div>
      <RecordLayout
        aside={
          <>
            <Skeleton className="h-52 rounded-card" />
            <Skeleton className="h-52 rounded-card" />
          </>
        }
        past={<Skeleton className="h-64 rounded-card" />}
      >
        <Skeleton className="h-44 rounded-card" />
      </RecordLayout>
    </div>
  )
}

/**
 * The way back to the list, and the record or why it is not here. A load that
 * failed with the record on screen keeps it, and says so.
 */
export function RecordPage<Data>({
  back,
  noun,
  query,
  children,
}: {
  /** The list it is from: "All transfers". */
  back: { href: string; label: string }
  /** What it is, in a sentence: "The transfer did not load". */
  noun: string
  query: RecordQuery<Data>
  children: (record: Data) => ReactNode
}) {
  const missing = isApiError(query.error) && query.error.status === 404
  return (
    <div className="flex flex-col gap-3">
      <BackLink {...back} />
      {query.isError && query.data && (
        <Typography variant="body-sm" tone="muted">
          This {noun} could not be loaded again. It is shown as it was when it
          last loaded.
        </Typography>
      )}
      <ContentState
        status={
          query.isPending
            ? 'loading'
            : showsLoadError(query)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel={`Loading the ${noun}`}
        loading={<Placeholder />}
        error={{
          title: missing
            ? `There is no such ${noun}`
            : `The ${noun} did not load`,
          description: missing
            ? 'Check the link, or go back to the list.'
            : errorMessage(query.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void query.refetch(),
        }}
      >
        {query.data !== undefined && (
          <div className="flex flex-col gap-6">{children(query.data)}</div>
        )}
      </ContentState>
    </div>
  )
}

/** Whose record it is, for CustomerName. */
export interface RecordOwner {
  id: string
  name: string | null
}

/**
 * The top of the page: "Withdrawal of 25.00 ACUSD, Jordan Lee", where it
 * stands beside it, and under it one or two sentences about why.
 */
export function RecordHeader({
  title,
  owner,
  status,
  children,
}: {
  title: ReactNode
  /** Left out where the reader may not see whose it is. */
  owner?: RecordOwner
  /** One status pill, or two. */
  status?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Typography
          variant="h2"
          as="h1"
          className="min-w-0 [overflow-wrap:anywhere]"
        >
          {title}
          {owner && (
            <>
              , <CustomerName {...owner} />
            </>
          )}
        </Typography>
        {status}
      </div>
      {children && (
        <Typography
          variant="body-sm"
          tone="muted"
          as="div"
          className="max-w-3xl"
        >
          {children}
        </Typography>
      )}
    </div>
  )
}

/**
 * Two columns where there is room: on the left what can be done and what
 * matters for it, with the past under it, and on the right the facts to look
 * something up in. In one column the facts come before the past, as they do
 * for a screen reader.
 */
export function RecordLayout({
  children,
  aside,
  past,
}: {
  /** What can be done, and what matters for that decision. */
  children?: ReactNode
  aside: ReactNode
  past?: ReactNode
}) {
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_21rem] xl:grid-rows-[auto_1fr]">
      <div className="flex min-w-0 flex-col gap-4 empty:hidden sm:[--fact:9.5rem]">
        {children}
      </div>
      {/* The facts are there to look something up in: flat cards with small
          titles, so the eye goes to what can be done first */}
      <div
        data-aside=""
        className="grid min-w-0 content-start gap-4 [--fact:6.5rem] *:bg-transparent *:shadow-none sm:max-xl:grid-cols-2 xl:col-start-2 xl:row-span-2 xl:row-start-1"
      >
        {aside}
      </div>
      {past && <div className="flex min-w-0 flex-col gap-4">{past}</div>}
    </div>
  )
}
