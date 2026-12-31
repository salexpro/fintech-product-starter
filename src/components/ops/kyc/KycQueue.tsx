'use client'

import { useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { Badge, Button, StatusPill, type DataTableColumn } from '@acme/ui'
import { Toolbar } from '~components/ops/Toolbar'
import {
  RESIDENCE_COUNTRY_LABELS,
  type ResidenceCountry,
} from '~domain/onboarding/answers'
import { FilterBar } from '~components/data/FilterBar'
import { RecordTable } from '~components/data/RecordTable'
import { formatListTime } from '~components/ops/format'
import { RowLink, Waited } from '~components/ops/list-parts'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  applicantName,
  KYC_STATE_PILLS,
  kycListQueryOptions,
  reasonWords,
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

const countryOf = (application: KycApplication) => {
  const country = application.answers.residenceCountry
  return country && RESIDENCE_COUNTRY_LABELS[country as ResidenceCountry]
}

const columnsFor = (queue: boolean): DataTableColumn<KycApplication>[] => [
  {
    id: 'applicant',
    header: 'Applicant',
    width: '14rem',
    cell: (application) =>
      application.answers.politicallyExposed ? (
        <span className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
          {applicantName(application)}{' '}
          <Badge tone="warning" size="sm">
            Politically exposed
          </Badge>
        </span>
      ) : (
        applicantName(application)
      ),
  },
  {
    id: 'country',
    header: 'Lives in',
    grow: true,
    onSmall: 'line',
    cell: countryOf,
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
      ] satisfies DataTableColumn<KycApplication>[])
    : ([
        {
          id: 'state',
          header: 'State',
          width: '9rem',
          onSmall: 'aside',
          cell: ({ state }) => <StatusPill quiet {...KYC_STATE_PILLS[state]} />,
        },
        {
          id: 'outcome',
          header: 'Outcome',
          width: '16rem',
          hideOnSmall: true,
          cell: ({ outcomeReason }) =>
            outcomeReason && reasonWords(outcomeReason),
        },
        {
          id: 'applied',
          header: 'Applied',
          numeric: true,
          width: '8.5rem',
          onSmall: 'line',
          cell: ({ createdAt }) => formatListTime(createdAt),
        },
      ] satisfies DataTableColumn<KycApplication>[])),
]

/**
 * The identity applications, a page at a time. By default the queue:
 * the applications that wait for a reviewer, the longest waiting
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
          description: 'An application that needs a reviewer shows up here.',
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
          label="Filter identity reviews"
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
        rowHref={(application) => `/ops/kyc/${application.id}`}
        linkAs={RowLink}
        caption={
          queue
            ? 'Applications waiting for a reviewer, the one that has waited longest first'
            : 'Applications, the newest first'
        }
        empty={empty}
      />
    </>
  )
}
