'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'
import { z } from 'zod'

import {
  Button,
  Card,
  DataTable,
  StatusPill,
  type DataTableColumn,
  type DataTableLinkProps,
} from '@acme/ui'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { formatTime } from '~components/ops/holds/holds-query'
import { RESIDENCE_COUNTRY_LABELS } from '~domain/onboarding/answers'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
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

/** A row link that moves on the client, as the app's other links do. */
function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

const columnsFor = (
  queue: boolean
): DataTableColumn<KybApplicationSummary>[] => [
  {
    id: 'business',
    header: 'Business',
    cell: ({ legalName }) => (
      <span className="[overflow-wrap:anywhere]">
        {legalName ?? 'No name on file'}
      </span>
    ),
  },
  {
    id: 'applicant',
    header: 'Applicant',
    cell: ({ applicant }) => (
      <span className="[overflow-wrap:anywhere]">
        {applicant.name ?? applicant.email ?? 'Unknown applicant'}
      </span>
    ),
  },
  {
    id: 'country',
    header: 'Country',
    cell: ({ country }) =>
      country ? RESIDENCE_COUNTRY_LABELS[country] : 'Not chosen',
    hideOnSmall: true,
  },
  {
    id: 'at',
    header: queue ? 'Waiting since' : 'Applied',
    numeric: true,
    cell: (application) =>
      formatTime(queue ? application.updatedAt : application.createdAt),
  },
  {
    id: 'state',
    header: 'State',
    cell: ({ state }) => {
      const pill = KYB_STATE_PILLS[state]
      return <StatusPill status={pill.status} label={pill.label} />
    },
  },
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
  const tableId = useId()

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
    <div className="flex flex-col gap-4">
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
      <Card padding="none" className="overflow-hidden">
        {applications.isError && applications.data && (
          <p className="px-4 pt-4 text-body-sm text-fg-muted">
            The applications could not be loaded again. These are the ones
            loaded before.
          </p>
        )}
        <DataTable
          id={tableId}
          columns={columnsFor(queue)}
          rows={applications.data?.applications ?? []}
          rowKey={(application) => application.id}
          rowHref={(application) => `/ops/kyb/${application.id}`}
          linkAs={RowLink}
          caption={
            queue
              ? 'Businesses waiting for a reviewer, the one that has waited longest first'
              : 'Business applications, the newest first'
          }
          loading={applications.isPending}
          error={
            showsLoadError(applications)
              ? {
                  title: 'The applications did not load',
                  description: errorMessage(
                    applications.error,
                    'Try again in a moment.'
                  ),
                  onRetry: () => void applications.refetch(),
                }
              : null
          }
          empty={empty}
        />
        <CursorPager
          state={filters}
          nextCursor={applications.data?.nextCursor}
          loading={applications.isPending || applications.isPlaceholderData}
          focusTarget={tableId}
          label="Pages of applications"
          className="border-t border-border p-4"
        />
      </Card>
    </div>
  )
}
