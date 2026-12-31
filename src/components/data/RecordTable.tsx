'use client'

import { useId } from 'react'

import { cn, DataTable, type DataTableProps } from '@acme/ui'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { CursorPager, type CursorPagerProps } from './CursorPager'

export interface RecordTableProps<Row> extends Pick<
  DataTableProps<Row>,
  'columns' | 'rowKey' | 'rowHref' | 'linkAs' | 'caption' | 'empty'
> {
  /** What the rows are, in the plural: "transfers". */
  what: string
  /** The query of the page, as useQuery answers it. */
  query: {
    data: { nextCursor?: string | null } | undefined
    error: unknown
    isError: boolean
    isPending: boolean
    /** The page before is still on screen, while the next one loads. */
    isPlaceholderData: boolean
    refetch: () => unknown
  }
  /** The rows of the page, or undefined while there is none. */
  rows: readonly Row[] | undefined
  /** The page in the URL, from useUrlState. */
  state: CursorPagerProps['state']
}

/**
 * One page of a list of records, with what every such list needs around
 * it: the pager, the error with its retry, and a word about rows that
 * could not be loaded again. The filters are the list's own (FilterBar).
 *
 * While the next page loads, the one before stays, a little fainter. Keep
 * it with `placeholderData` on the query.
 */
export function RecordTable<Row>({
  what,
  query,
  rows,
  state,
  ...table
}: RecordTableProps<Row>) {
  const tableId = useId()
  return (
    <>
      {query.isError && query.data && (
        <p className="border-b border-border px-4 py-3 text-body-sm text-fg-muted">
          The {what} could not be loaded again. These are the ones loaded
          before.
        </p>
      )}
      <DataTable
        id={tableId}
        rows={rows}
        loading={query.isPending}
        error={
          showsLoadError(query)
            ? {
                title: `The ${what} did not load`,
                description: errorMessage(
                  query.error,
                  'Try again in a moment.'
                ),
                onRetry: () => void query.refetch(),
              }
            : null
        }
        className={cn(
          'transition-opacity duration-(--duration-base) ease-standard motion-reduce:transition-none',
          query.isPlaceholderData && 'opacity-60'
        )}
        {...table}
      />
      <CursorPager
        state={state}
        nextCursor={query.data?.nextCursor}
        loading={query.isPending || query.isPlaceholderData}
        focusTarget={tableId}
        label={`Pages of ${what}`}
        className="border-t border-border px-4 py-3"
      />
    </>
  )
}
