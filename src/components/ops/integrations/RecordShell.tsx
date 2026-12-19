'use client'

import type { UseQueryResult } from '@tanstack/react-query'
import Link from 'next/link'
import type { ReactNode } from 'react'

import { ContentState, Skeleton, Typography } from '@acme/ui'
import { TEXT_LINK } from '~components/ops/text-link'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

/**
 * What the three detail pages of this area share: the link back, the
 * loading and error states, and a stale copy said in one line.
 */
export function RecordShell<T, E>({
  query,
  noun,
  back,
  children,
}: {
  query: UseQueryResult<T, E>
  /** The record in words, such as "key". */
  noun: string
  back: { href: string; label: string }
  children: (data: T) => ReactNode
}) {
  const missing = isApiError(query.error) && query.error.status === 404
  return (
    <div className="flex flex-col gap-4">
      <Link href={back.href} className={`self-start text-body-sm ${TEXT_LINK}`}>
        {back.label}
      </Link>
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
        loading={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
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
        {query.data !== undefined && children(query.data)}
      </ContentState>
    </div>
  )
}
