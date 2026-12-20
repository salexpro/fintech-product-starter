'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'
import { z } from 'zod'

import {
  DataTable,
  type DataTableColumn,
  type DataTableLinkProps,
} from '@acme/ui'
import { isAccountCode } from '~domain/ledger/accounts'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { IdFilterNotice } from '~components/ops/audit/IdFilterNotice'
import { formatTime } from '~components/ops/holds/holds-query'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  JOURNAL_KIND_OPTIONS,
  journalsQueryOptions,
  type JournalSummary,
  type JournalsQuery,
} from './ledger-query'
import { LedgerAmount } from './LedgerAmount'

const ANY = 'any'

/**
 * The filters of the list, kept in the query string. The account has no
 * field in the bar: a link from a journal's entries or from the check
 * sets it.
 */
export const journalFilters = defineUrlState({
  kind: z
    .string()
    .regex(/^(any|[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*)$/)
    .max(96)
    .default(ANY),
  reference: z
    .string()
    .trim()
    .max(200)
    .regex(/^[A-Za-z0-9_.:-]*$/)
    .default(''),
  account: z
    .string()
    .refine((value) => value === '' || isAccountCode(value))
    .default(''),
})

function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

const columns: DataTableColumn<JournalSummary>[] = [
  {
    id: 'kind',
    header: 'Kind',
    cell: (journal) => <code className="break-all">{journal.kind}</code>,
  },
  {
    id: 'moved',
    header: 'Moved',
    numeric: true,
    cell: (journal) => (
      // One amount an asset: a fill moves shares and dollars
      <span className="inline-flex flex-wrap justify-end gap-x-2">
        {journal.amounts.map(({ amount, asset }) => (
          <LedgerAmount key={asset} amount={amount} asset={asset} />
        ))}
      </span>
    ),
  },
  {
    id: 'reference',
    header: 'Reference',
    hideOnSmall: true,
    cell: (journal) => <code className="break-all">{journal.reference}</code>,
  },
  {
    id: 'posted',
    header: 'Posted',
    numeric: true,
    cell: (journal) => formatTime(journal.postedAt),
  },
]

/**
 * The ledger's journals, newest first, a page at a time. The filters
 * and the page are in the URL. Each row links to its journal.
 */
export function JournalsList() {
  const filters = useUrlState(journalFilters)
  const { kind, reference, account } = filters.values
  const tableId = useId()

  const query: JournalsQuery = {
    ...(kind !== ANY ? { kind } : {}),
    ...(reference !== '' ? { reference } : {}),
    ...(account !== '' ? { account } : {}),
    ...(filters.cursor ? { cursor: filters.cursor } : {}),
  }
  // The page before stays on screen while the next one loads
  const journals = useQuery({
    ...journalsQueryOptions(query),
    placeholderData: keepPreviousData,
  })

  const kindOptions = [
    { value: ANY, label: 'Any kind' },
    ...JOURNAL_KIND_OPTIONS,
    // A kind from a link that the list does not name
    ...(kind === ANY || JOURNAL_KIND_OPTIONS.some((o) => o.value === kind)
      ? []
      : [{ value: kind, label: kind }]),
  ]

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 px-4 pt-4 sm:px-6">
        <FilterBar
          state={filters}
          label="Filter journals"
          selects={[{ key: 'kind', label: 'Kind', options: kindOptions }]}
          search={{
            key: 'reference',
            label: 'Reference',
            hint: 'The record it happened to, in full: a transfer, an order, a fill.',
            invalidMessage: 'A reference has letters, digits and dashes only.',
          }}
        />
        {account !== '' && (
          <IdFilterNotice
            label="Only journals with an entry on"
            value={account}
            onClear={() => filters.set({ account: '' })}
            clearLabel="Every account"
          />
        )}
      </div>
      {journals.isError && journals.data && (
        <p className="px-4 text-body-sm text-fg-muted sm:px-6">
          The journals could not be loaded again. These are the ones loaded
          before.
        </p>
      )}
      <DataTable
        id={tableId}
        columns={columns}
        rows={journals.data?.journals}
        rowKey={(journal) => journal.id}
        rowHref={(journal) => `/ops/ledger/${journal.id}`}
        linkAs={RowLink}
        caption="Journals, newest first"
        loading={journals.isPending}
        error={
          showsLoadError(journals)
            ? {
                title: 'The journals did not load',
                description: errorMessage(
                  journals.error,
                  'Try again in a moment.'
                ),
                onRetry: () => void journals.refetch(),
              }
            : null
        }
        empty={
          filters.filtered
            ? {
                title: 'No journal matches these filters',
                description: 'Clear the filters to see every journal.',
              }
            : {
                title: 'Nothing was posted yet',
                description: 'Each movement of money posts a journal here.',
              }
        }
      />
      <CursorPager
        state={filters}
        nextCursor={journals.data?.nextCursor}
        loading={journals.isPending || journals.isPlaceholderData}
        focusTarget={tableId}
        label="Pages of journals"
        className="px-4 pb-4 sm:px-6"
      />
    </div>
  )
}
