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
import {
  RESIDENCE_COUNTRY_LABELS,
  type ResidenceCountry,
} from '~domain/onboarding/answers'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { formatTime } from '~components/ops/holds/holds-query'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  applicantName,
  KYC_STATE_PILLS,
  kycListQueryOptions,
  type KycApplication,
  type KycListFilter,
} from './kyc-query'

/** The lists the filter offers: the queue, the ends, and every state. */
const STATES = [
  { value: 'in_review', label: 'In review' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'expired', label: 'Expired' },
  { value: 'all', label: 'All' },
] as const satisfies readonly { value: KycListFilter; label: string }[]

/**
 * An application id as it is pasted, with any case and spaces around
 * it, checked as the API checks it, or nothing. An id the API would
 * refuse is refused here, so it never comes back as a load error.
 */
const applicationIdField = z
  .string()
  .trim()
  .toLowerCase()
  .refine((value) => value === '' || z.uuid().safeParse(value).success)
  .default('')

/** The filters of the identity reviews, kept in the query string. */
export const kycFilters = defineUrlState({
  state: z
    .enum(STATES.map(({ value }) => value) as [KycListFilter])
    .default('in_review'),
  id: applicationIdField,
})

/** A row link that moves on the client, as the app's other links do. */
function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

const countryOf = (application: KycApplication) => {
  const country = application.answers.residenceCountry
  return country
    ? RESIDENCE_COUNTRY_LABELS[country as ResidenceCountry]
    : 'Not answered'
}

const columnsFor = (queue: boolean): DataTableColumn<KycApplication>[] => [
  {
    id: 'applicant',
    header: 'Applicant',
    cell: (application) => (
      <span className="[overflow-wrap:anywhere]">
        {applicantName(application)}
      </span>
    ),
  },
  { id: 'country', header: 'Lives in', cell: countryOf, hideOnSmall: true },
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
    cell: (application) => {
      const pill = KYC_STATE_PILLS[application.state]
      return <StatusPill status={pill.status} label={pill.label} />
    },
  },
]

/**
 * The identity applications, a page at a time. By default the queue:
 * the applications the provider could not decide, the longest waiting
 * first. The filter bar shows another state or all of them, and finds
 * one application by its id. The filters and the page's cursor are in
 * the query string, so a list is a link and Back returns to the one
 * before. Each row links to the application, where it is decided.
 */
export function KycQueue() {
  const filters = useUrlState(kycFilters)
  const { state, id } = filters.values
  const applications = useQuery(
    kycListQueryOptions({ state, id: id || null, cursor: filters.cursor })
  )
  const rows = applications.data?.applications ?? []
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
            'An application the provider cannot decide shows up here.',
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
        label="Filter identity reviews"
        selects={[{ key: 'state', label: 'State', options: STATES }]}
        search={{
          key: 'id',
          label: 'Application id',
          hint: 'The full id of one application.',
          invalidMessage: 'That is not an application id. Paste all of it.',
        }}
      />
      <Card padding="none" className="overflow-hidden">
        {/* A load that failed with applications on screen keeps them */}
        {applications.isError && applications.data && (
          <p className="px-4 pt-4 text-body-sm text-fg-muted">
            The applications could not be loaded again. These are the ones
            loaded before.
          </p>
        )}
        <DataTable
          id={tableId}
          columns={columnsFor(queue)}
          rows={rows}
          rowKey={(application) => application.id}
          rowHref={(application) => `/ops/kyc/${application.id}`}
          linkAs={RowLink}
          caption={
            queue
              ? 'Applications waiting for a reviewer, the one that has waited longest first'
              : 'Applications, the newest first'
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
