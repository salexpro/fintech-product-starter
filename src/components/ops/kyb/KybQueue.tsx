'use client'

import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { Button, StatusPill, type DataTableColumn } from '@acme/ui'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { formatListTime } from '~components/ops/format'
import { RowLink, Waited } from '~components/ops/list-parts'
import { Toolbar } from '~components/ops/Toolbar'
import { RESIDENCE_COUNTRY_LABELS } from '~domain/onboarding/answers'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  KYB_STATE_PILLS,
  kybListQueryOptions,
  type KybApplicationSummary,
  type KybListFilter,
} from './kyb-query'

/** The lists the filter offers: the queue, the ends, and every state. */
const STATES = [
  { value: 'in_review', label: 'In review' },
  { value: 'needs_info', label: 'Change asked for' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'expired', label: 'Expired' },
  { value: 'all', label: 'All' },
] as const satisfies readonly { value: KybListFilter; label: string }[]

/** The filters of the business reviews, kept in the query string. */
export const kybFilters = defineUrlState({
  state: z
    .enum(STATES.map(({ value }) => value) as [KybListFilter])
    .default('in_review'),
  // Checked as the API checks it, so an id it would refuse is refused here
  id: z
    .string()
    .trim()
    .toLowerCase()
    .refine((value) => value === '' || z.uuid().safeParse(value).success)
    .default(''),
})

const columnsFor = (
  queue: boolean
): DataTableColumn<KybApplicationSummary>[] => [
  {
    id: 'business',
    header: 'Business',
    grow: true,
    cell: ({ legalName }) => legalName ?? 'No name on file',
  },
  {
    id: 'applicant',
    header: 'Applicant',
    width: '11rem',
    onSmall: 'line',
    cell: ({ applicant }) => applicant.name ?? applicant.email,
  },
  {
    id: 'country',
    header: 'Country',
    width: '9rem',
    onSmall: 'line',
    cell: ({ country }) => country && RESIDENCE_COUNTRY_LABELS[country],
  },
  ...(queue
    ? ([
        {
          id: 'waiting',
          header: 'Waiting',
          numeric: true,
          width: '7rem',
          cell: ({ updatedAt }) => <Waited since={updatedAt} />,
        },
      ] satisfies DataTableColumn<KybApplicationSummary>[])
    : ([
        {
          id: 'state',
          header: 'State',
          width: '10rem',
          onSmall: 'aside',
          cell: ({ state }) => <StatusPill quiet {...KYB_STATE_PILLS[state]} />,
        },
        {
          id: 'applied',
          header: 'Applied',
          numeric: true,
          width: '8.5rem',
          onSmall: 'line',
          cell: ({ createdAt }) => formatListTime(createdAt),
        },
      ] satisfies DataTableColumn<KybApplicationSummary>[])),
]

/**
 * The business applications, a page at a time: by default the queue, the
 * longest waiting first. The filters and the cursor are in the query
 * string, so a list is a link.
 */
export function KybQueue() {
  const filters = useUrlState(kybFilters)
  const { state, id } = filters.values
  const applications = useQuery(
    kybListQueryOptions({ state, id: id || null, cursor: filters.cursor })
  )
  const queue = state === 'in_review'

  const empty = id
    ? {
        title: 'No application has this id here',
        description:
          state === 'all'
            ? 'Check the id, or clear the search.'
            : 'It may be in another state.',
        action:
          state === 'all' ? undefined : (
            <Button
              variant="outline"
              onClick={() => filters.set({ state: 'all' })}
            >
              Look in all
            </Button>
          ),
      }
    : queue
      ? {
          title: 'Nothing waits for a reviewer',
          description:
            'A business application shows up here once its checks have reported.',
        }
      : {
          title: 'No application is in this state',
          description: 'Try another state.',
          action: (
            <Button variant="outline" onClick={() => filters.reset()}>
              Back to the queue
            </Button>
          ),
        }

  return (
    <>
      <Toolbar>
        <FilterBar
          state={filters}
          label="Filter business reviews"
          selects={[{ key: 'state', label: 'State', options: STATES }]}
          search={{
            key: 'id',
            label: 'Application id',
            hint: 'The full id of one application.',
            invalidMessage: 'That is not an application id. Paste all of it.',
          }}
        />
      </Toolbar>
      <RecordTable
        what="applications"
        query={applications}
        rows={applications.data?.applications}
        state={filters}
        columns={columnsFor(queue)}
        rowKey={(application) => application.id}
        rowHref={(application) => `/ops/kyb/${application.id}`}
        linkAs={RowLink}
        caption={
          queue
            ? 'Businesses waiting for a reviewer, the one that has waited longest first'
            : 'Business applications, the newest first'
        }
        empty={empty}
      />
    </>
  )
}
