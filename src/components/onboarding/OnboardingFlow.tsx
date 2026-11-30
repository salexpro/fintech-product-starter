'use client'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  Timeline,
  type TimelineStep,
} from '@acme/ui'
import { capabilitiesQueryKey } from '~components/auth/use-capabilities'
import type { InfoRequest } from '~domain/onboarding/answers'
import {
  ONBOARDING_STATUS_COPY,
  upcomingApplicationSteps,
} from '~domain/onboarding/status'
import { stopOnClientError } from '~lib/api/polling'

import {
  onboardingQueryKey,
  onboardingQueryOptions,
  onboardingRefetchInterval,
  type OnboardingData,
} from './onboarding-query'
import { OnboardingForm } from './OnboardingForm'
import { OnboardingStatusCard } from './OnboardingStatusCard'

/** The steps so far, then the ones still ahead. */
function stepsOf(view: OnboardingData): TimelineStep[] {
  const upcoming = upcomingApplicationSteps(view.application?.state ?? null)
  return [
    ...view.timeline,
    ...upcoming.map((title, index) => ({
      id: `upcoming-${index}`,
      title,
      tone: 'upcoming' as const,
    })),
  ]
}

/** Whether the person answers on this page, without pressing anything first. */
function formOpen(view: OnboardingData): boolean {
  switch (view.status) {
    case 'not_started':
    case 'more_needed':
      return true
    case 'in_progress':
      return view.application?.state === 'draft'
    default:
      return false
  }
}

export interface OnboardingFlowProps {
  /** The name on the application: the one the person signed in with. */
  name: string
  /** The server's answer, read for this request. */
  initial: OnboardingData
}

/**
 * The onboarding page: where the person stands, the form when the next
 * step is theirs, and what has happened so far.
 *
 * While the provider, the background work or a reviewer has the next
 * step, it asks the server again by itself, less often the longer
 * nothing happens, and stops once the status is one only the person
 * can change. It shows only what the server said: a send shows "being
 * checked" because the server answered that, and an approval shows
 * once the server has made it. A poll that fails keeps what the page
 * knows on screen, with a small notice.
 */
export function OnboardingFlow({ name, initial }: OnboardingFlowProps) {
  const queryClient = useQueryClient()
  const query = useQuery({
    ...onboardingQueryOptions,
    initialData: initial,
    refetchInterval: (current) =>
      onboardingRefetchInterval({
        data: current.state.data,
        error: current.state.error,
      }),
  })
  // Never without data: the page starts from the server's answer
  const view = query.data ?? initial
  const [startingAgain, setStartingAgain] = useState(false)
  // What the page's live region reads out. One region, always on the
  // page, whose text is replaced: a region that appears with its text
  // is often not read at all.
  const [note, setNote] = useState<string | null>(null)
  // A status that arrives by polling is read out by its title. Not the
  // first one, which is on the page already, and not one the person's
  // own save or send led to: that reads out what they did instead.
  const [heard, setHeard] = useState(view.status)
  if (view.status !== heard) {
    setHeard(view.status)
    setNote(ONBOARDING_STATUS_COPY[view.status].title)
  }
  // A save or a send can take away the control that had focus: the
  // form closes, or comes back as a new one. Focus then moves to the
  // heading of the status card, which says where the person stands.
  const heading = useRef<HTMLHeadingElement>(null)
  const [written, setWritten] = useState(0)
  useEffect(() => {
    if (written > 0) heading.current?.focus()
  }, [written])

  // What the person may do follows from the verification. Read it again
  // once the server says it happened.
  const approved = view.status === 'approved'
  useEffect(() => {
    if (approved) {
      void queryClient.invalidateQueries({ queryKey: capabilitiesQueryKey })
    }
  }, [approved, queryClient])

  const showForm = formOpen(view) || startingAgain
  const application = view.application

  return (
    <div className="flex flex-col gap-4">
      {query.isError && (
        <p className="text-caption text-fg-muted">
          {stopOnClientError(query.error)
            ? 'This page could not check for news and has stopped. Reload it to see where you stand.'
            : 'This page could not check for news just now. It tries again by itself.'}
        </p>
      )}
      <OnboardingStatusCard
        view={view}
        formShown={showForm}
        headingRef={heading}
        onStartAgain={() => setStartingAgain(true)}
      />
      <p aria-live="polite" className="sr-only">
        {note}
      </p>

      {showForm && (
        <Card>
          <CardHeader>
            <CardTitle as="h2">Your answers</CardTitle>
            <CardDescription>
              A few questions every money app has to ask. Then a short identity
              check, and a decision.
            </CardDescription>
          </CardHeader>
          <OnboardingForm
            // A new application starts from the last answers, as a
            // convenience, and is a new form with new keys
            key={startingAgain ? 'again' : (application?.id ?? 'new')}
            name={name}
            answers={application?.answers ?? null}
            requestedInfo={
              view.status === 'more_needed'
                ? ((application?.requestedInfo ?? null) as InfoRequest | null)
                : null
            }
            // "Start again" is gone once the form is open: its first
            // question takes focus
            focusFirst={startingAgain}
            onDone={(next, how) => {
              queryClient.setQueryData(onboardingQueryKey, next)
              setHeard(next.status)
              setWritten((count) => count + 1)
              setStartingAgain(false)
              setNote(
                how === 'saved'
                  ? 'Your answers are saved.'
                  : 'Your answers were sent.'
              )
            }}
          />
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle as="h2">What happened so far</CardTitle>
        </CardHeader>
        <Timeline steps={stepsOf(view)} />
      </Card>
    </div>
  )
}
