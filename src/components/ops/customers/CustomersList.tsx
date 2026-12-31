'use client'

import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { useState } from 'react'
import { z } from 'zod'

import { StatusPill, type DataTableColumn } from '@acme/ui'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { formatListTime } from '~components/ops/format'
import { customerHref, RowLink } from '~components/ops/list-parts'
import { Toolbar } from '~components/ops/Toolbar'
import { CUSTOMER_STATUSES } from '~domain/customers/customer'
import {
  CUSTOMER_SEARCH_HINT,
  CUSTOMER_SEARCH_INVALID,
  readCustomerSearch,
} from '~domain/customers/search'
import {
  defineUrlState,
  useUrlState,
  type UrlState,
  type UrlValues,
} from '~lib/url-state'

import {
  CUSTOMER_KIND_LABELS,
  CUSTOMER_STATUS_PILLS,
  customerListQueryOptions,
  type CustomerStatus,
  type OpsCustomerSummary,
} from './customers-query'

const STATUSES = ['any', ...CUSTOMER_STATUSES] as ['any', ...CustomerStatus[]]

const status = z.enum(STATUSES).default('any')

/** The part of the filters that is in the query string. */
const inUrl = defineUrlState({ status })

const customerFilters = defineUrlState({
  status,
  /** What the server would refuse is refused here, before it is asked. */
  search: z
    .string()
    .trim()
    .refine((text) => text === '' || readCustomerSearch(text) !== null)
    .default(''),
})

type Shape = (typeof customerFilters)['shape']
type Filters = UrlValues<Shape>

/** Where this tab keeps what was looked for last, beside what it loaded. */
const LAST_SEARCH = ['customerSearch'] as const

/**
 * The filters of the list. The status and the page are in the query string,
 * as in every list. What was typed is not: a name or an email address has no
 * place in an address, which servers and browsers keep. It stays in this tab
 * for a few minutes, so that Back from a customer returns to what was found,
 * and goes when somebody signs out.
 */
function useCustomerFilters(): UrlState<Shape> {
  const url = useUrlState(inUrl)
  const queryClient = useQueryClient()
  const [search, setSearch] = useState(
    () => queryClient.getQueryData<string>(LAST_SEARCH) ?? ''
  )
  const look = (text: string) => {
    queryClient.setQueryData(LAST_SEARCH, text)
    setSearch(text)
  }
  return {
    ...url,
    definition: customerFilters,
    values: { ...url.values, search },
    filtered: url.filtered || search !== '',
    set: ({ search: typed, ...rest }) => {
      if (typed !== undefined && typed !== search) {
        look(typed)
        // The cursor belongs to the list before
        url.setCursor(null)
      }
      url.set(rest)
    },
    reset: () => {
      look('')
      url.reset()
    },
  }
}

const STATUS_OPTIONS = [
  { value: 'any', label: 'Any status' },
  ...CUSTOMER_STATUSES.map((value) => ({
    value,
    label: CUSTOMER_STATUS_PILLS[value].label,
  })),
]

const columns: DataTableColumn<OpsCustomerSummary>[] = [
  {
    id: 'name',
    header: 'Customer',
    width: '13rem',
    // Somebody without a name is found by their address
    cell: ({ name, email, id }) => name ?? email ?? id,
  },
  {
    id: 'email',
    header: 'Email',
    grow: true,
    onSmall: 'line',
    cell: ({ email }) => email,
  },
  {
    id: 'kind',
    header: 'Kind',
    width: '6.5rem',
    hideOnSmall: true,
    cell: ({ kind }) => CUSTOMER_KIND_LABELS[kind],
  },
  {
    id: 'status',
    header: 'Status',
    width: '13rem',
    onSmall: 'aside',
    cell: ({ status, verifiedAt }) => (
      <>
        <StatusPill quiet {...CUSTOMER_STATUS_PILLS[status]} />
        {!verifiedAt && (
          <span className="ml-2 hidden text-fg-muted sm:inline">
            Not verified
          </span>
        )}
      </>
    ),
  },
  {
    id: 'since',
    header: 'Since',
    numeric: true,
    width: '8.5rem',
    onSmall: 'line',
    cell: ({ createdAt }) => formatListTime(createdAt),
  },
]

/** What the list says with nothing in it. */
function emptyOf({ status, search }: Filters) {
  if (search) {
    return {
      title: 'No customer matches',
      description: `Letters are compared as they are. ${CUSTOMER_SEARCH_INVALID}`,
    }
  }
  return status === 'restricted'
    ? {
        title: 'No account is frozen',
        description: 'An account that somebody on staff freezes shows up here.',
      }
    : status === 'any'
      ? {
          title: 'No customers yet',
          description: 'Somebody shows up here once they have an account.',
        }
      : { title: `No account is ${status}` }
}

/**
 * Every customer, the newest first, or the ones a search finds. A search is
 * a whole email address, the start of a name, or an id: the rules are in
 * src/domain/customers/search.ts, and the server asks them again.
 */
export function CustomersList() {
  const filters = useCustomerFilters()
  const { search, status: chosen } = filters.values
  const query = useQuery({
    ...customerListQueryOptions({
      status: chosen === 'any' ? null : chosen,
      search,
      cursor: search === '' ? filters.cursor : null,
    }),
    // The rows of the page before stay while the next one loads
    placeholderData: keepPreviousData,
  })
  const isCut = search !== '' && query.data?.truncated

  return (
    <>
      <Toolbar
        below={
          isCut && (
            <p className="pl-1 text-body-sm text-fg-muted">
              More customers match. Type more of the name to find the rest.
            </p>
          )
        }
      >
        <FilterBar
          state={filters}
          label="Filter customers"
          selects={[
            { key: 'status', label: 'Status', options: STATUS_OPTIONS },
          ]}
          search={{
            key: 'search',
            label: 'Email, name or customer id',
            hint: CUSTOMER_SEARCH_HINT,
            invalidMessage: CUSTOMER_SEARCH_INVALID,
          }}
        />
      </Toolbar>
      <RecordTable
        what="customers"
        query={query}
        rows={query.data?.customers}
        state={filters}
        columns={columns}
        rowKey={({ id }) => id}
        rowHref={({ id }) => customerHref(id)}
        linkAs={RowLink}
        caption={
          search
            ? 'The customers that match, by name'
            : 'Customers, the newest first'
        }
        empty={emptyOf(filters.values)}
      />
    </>
  )
}
