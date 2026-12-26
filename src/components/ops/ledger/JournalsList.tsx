'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { ShortId, type DataTableAmount, type DataTableColumn } from '@acme/ui'
import { isAccountCode } from '~domain/ledger/accounts'
import { journalKindWords } from '~domain/ledger/words'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { IdFilterNotice } from '~components/ops/audit/IdFilterNotice'
import { amountDisplayOf, formatListTime } from '~components/ops/format'
import { RowLink } from '~components/ops/list-parts'
import { Toolbar } from '~components/ops/ListPage'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  JOURNAL_KIND_OPTIONS,
  journalsQueryOptions,
  type JournalSummary,
  type JournalsQuery,
} from './ledger-query'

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

/**
 * The amounts of a journal, dollars first. A journal moves one asset, or
 * two against each other: a fill has shares and dollars, and a conversion
 * dollars and ACUSD.
 */
function amountsOf({ amounts }: JournalSummary): DataTableAmount[] {
  const dollars = amounts.filter(({ asset }) => asset === 'USD')
  const others = amounts.filter(({ asset }) => asset !== 'USD')
  return [...dollars, ...others].map(({ amount, asset }) => ({
    value: amount,
    ...amountDisplayOf(asset),
  }))
}

const columns: DataTableColumn<JournalSummary>[] = [
  {
    id: 'kind',
    header: 'What was posted',
    grow: true,
    cell: ({ kind }) => <span title={kind}>{journalKindWords(kind)}</span>,
  },
  {
    id: 'moved',
    header: 'Amount',
    width: '10rem',
    unit: 'ACUSD',
    amount: (journal) => amountsOf(journal).at(0) ?? null,
  },
  {
    id: 'against',
    header: 'Against',
    width: '10rem',
    unit: 'ACUSD',
    amount: (journal) => amountsOf(journal).at(1) ?? null,
  },
  {
    id: 'reference',
    header: 'Reference',
    width: '9.5rem',
    hideOnSmall: true,
    cell: ({ reference }) => <ShortId value={reference} label="reference" />,
  },
  {
    id: 'posted',
    header: 'Posted',
    numeric: true,
    width: '8.5rem',
    onSmall: 'line',
    cell: (journal) => formatListTime(journal.postedAt),
  },
]

/**
 * The ledger's journals, newest first, a page at a time. The filters
 * and the page are in the URL. Each row links to its journal.
 */
export function JournalsList() {
  const filters = useUrlState(journalFilters)
  const { kind, reference, account } = filters.values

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
      : [{ value: kind, label: journalKindWords(kind) }]),
  ]

  return (
    <>
      <Toolbar
        below={
          account !== '' && (
            <IdFilterNotice
              label="Only journals with an entry on"
              value={account}
              onClear={() => filters.set({ account: '' })}
              clearLabel="Every account"
            />
          )
        }
      >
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
      </Toolbar>
      <RecordTable
        what="journals"
        query={journals}
        rows={journals.data?.journals}
        state={filters}
        columns={columns}
        rowKey={(journal) => journal.id}
        rowHref={(journal) => `/ops/ledger/${journal.id}`}
        linkAs={RowLink}
        caption="Journals, newest first"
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
    </>
  )
}
