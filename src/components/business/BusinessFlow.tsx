'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Timeline,
  useAnnounce,
  useFocusAfter,
} from '@acme/ui'
import { capabilitiesQueryKey } from '~components/auth/use-capabilities'
import { useEndsHere } from '~components/app/use-ends-here'
import { NO_OWNER_REASON_LABELS } from '~domain/business/details'
import {
  BUSINESS_STATUS_COPY,
  upcomingBusinessSteps,
} from '~domain/business/status'
import { stopOnClientError } from '~lib/api/polling'

import {
  businessQueryOptions,
  businessRefetchInterval,
  type BusinessApplicationData,
  type BusinessData,
} from './business-query'
import { BusinessForm } from './BusinessForm'
import { CompanyFacts, PersonFacts } from './BusinessRecord'
import { BUSINESS_FORM_ANCHOR, BusinessStatusCard } from './BusinessStatusCard'

/** The statuses in which the applicant answers without pressing anything. */
const FORM_OPEN: readonly BusinessData['status'][] = [
  'not_started',
  'in_progress',
  'more_needed',
]

/** What the application holds, once it has left the applicant's hands. */
function BusinessDetails({
  application,
}: {
  application: BusinessApplicationData
}) {
  const { company, people, noOwnerReason } = application
  if (!company) return null
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle as="h2">The company</CardTitle>
        </CardHeader>
        <CardContent>
          <CompanyFacts company={company} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle as="h2">The people behind it</CardTitle>
        </CardHeader>
        <CardContent className="gap-0 divide-y divide-border">
          {people.map((person) => (
            <PersonFacts
              key={person.name}
              person={person}
              badges={
                person.isApplicant && (
                  <Badge tone="brand" size="sm">
                    You
                  </Badge>
                )
              }
            />
          ))}
        </CardContent>
        {noOwnerReason && (
          <p className="text-body-sm text-fg-muted">
            No owner is named: {NO_OWNER_REASON_LABELS[noOwnerReason]}.
          </p>
        )}
      </Card>
    </>
  )
}

/**
 * The business page: where the application stands, the form while the
 * next step is the applicant's, what was sent once it is not, and what
 * has happened so far.
 *
 * While the checks or a reviewer have the next step it asks the server
 * again by itself. It shows only what the server said: a write answers
 * with little, so the page reads the business again before it moves on.
 */
export function BusinessFlow({
  name,
  initial,
}: {
  /** The name on the application: the one the applicant signed in with. */
  name: string
  /** The server's answer, read for this request. */
  initial: BusinessData
}) {
  const queryClient = useQueryClient()
  const query = useQuery({
    ...businessQueryOptions,
    initialData: initial,
    refetchInterval: (current) =>
      businessRefetchInterval({
        data: current.state.data,
        error: current.state.error,
      }),
  })
  const view = query.data ?? initial
  const [startingAgain, setStartingAgain] = useState(false)
  const announce = useAnnounce()
  const focusAfter = useFocusAfter()
  const heading = useRef<HTMLHeadingElement>(null)

  // A status that arrives by polling is read out by its title
  const heard = useRef(view.status)
  useEffect(() => {
    if (view.status === heard.current) return
    heard.current = view.status
    announce(BUSINESS_STATUS_COPY[view.status].title)
  }, [view.status, announce])

  // What the customer may do follows from the verification
  const approved = view.status === 'approved'
  // The other pages say what is still to do, drawn on the server
  useEndsHere(approved)
  useEffect(() => {
    if (approved) {
      void queryClient.invalidateQueries({ queryKey: capabilitiesQueryKey })
    }
  }, [approved, queryClient])

  const showForm = FORM_OPEN.includes(view.status) || startingAgain
  const { application } = view
  const steps = [
    ...view.timeline,
    ...(approved ? [] : upcomingBusinessSteps(application?.state ?? null)).map(
      (title, index) => ({
        id: `upcoming-${index}`,
        title,
        tone: 'upcoming' as const,
      })
    ),
  ]

  return (
    <div className="flex flex-col gap-4">
      {query.isError && (
        <p className="text-caption text-fg-muted">
          {stopOnClientError(query.error)
            ? 'This page could not check for news and has stopped. Reload it to see where you stand.'
            : 'This page could not check for news just now. It tries again by itself.'}
        </p>
      )}
      <BusinessStatusCard
        view={view}
        formShown={showForm}
        headingRef={heading}
        onStartAgain={() => {
          setStartingAgain(true)
          focusAfter(() =>
            document
              .getElementById(BUSINESS_FORM_ANCHOR)
              ?.querySelector<HTMLElement>('[role="combobox"]')
          )
        }}
      />

      {showForm ? (
        <Card>
          <BusinessForm
            name={name}
            application={application}
            thresholdBps={view.ownerThresholdBps}
            onDone={async (how) => {
              const { data } = await query.refetch()
              if (data) heard.current = data.status
              if (how === 'kept') return
              setStartingAgain(false)
              if (how === 'sent') focusAfter(heading)
              announce(
                how === 'saved'
                  ? 'Your application is saved.'
                  : 'Your application was sent.'
              )
            }}
          />
        </Card>
      ) : (
        application && <BusinessDetails application={application} />
      )}

      {steps.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle as="h2">
              {view.timeline.length > 0
                ? 'What happened so far'
                : 'What happens next'}
            </CardTitle>
          </CardHeader>
          <Timeline steps={steps} />
        </Card>
      )}
    </div>
  )
}
