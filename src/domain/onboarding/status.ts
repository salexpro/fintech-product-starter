import { isVerified, type CustomerFacts } from '../customers/customer'
import type { TimelineDescription } from '../shared/timeline'
import type { ApplicationFacts, ApplicationState } from './application'

/**
 * Where a person stands with their identity verification, in the nine
 * states they are shown. The product keeps more detail than this (see
 * application.ts). A person needs to know three things: what is going
 * on, whether it is their turn, and what they can do next.
 */
export const ONBOARDING_STATUSES = [
  /** No application yet. */
  'not_started',
  /** Started, and the next step is the person's. */
  'in_progress',
  /** Sent. The next step is the provider's. */
  'being_checked',
  /** The check asked for one more thing. */
  'more_needed',
  /** A member of staff is deciding. */
  'with_reviewer',
  /** Verified. */
  'approved',
  /** Declined, and a new application may follow. */
  'declined_can_retry',
  /** Declined, and that is final. */
  'declined_final',
  /** The check ran out of time. A new application may follow. */
  'expired',
] as const
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number]

export function isOnboardingStatus(value: unknown): value is OnboardingStatus {
  return (
    typeof value === 'string' &&
    (ONBOARDING_STATUSES as readonly string[]).includes(value)
  )
}

export interface OnboardingFacts {
  customer: Pick<CustomerFacts, 'verifiedAt'>
  /** The customer's latest application, or null when there is none. */
  application: ApplicationFacts | null
}

/**
 * The status a person is shown, from their customer record and their
 * latest application. Pure, so the API, the overview card and the
 * tests give the same answer.
 *
 * A verified customer is `approved` whatever else is on file: the
 * customer record is what the rest of the product reads. That also
 * covers a customer who was verified without an application, as the
 * seeded demo customer is.
 */
export function onboardingStatusOf(facts: OnboardingFacts): OnboardingStatus {
  if (isVerified(facts.customer)) return 'approved'
  const { application } = facts
  if (application === null) return 'not_started'
  switch (application.state) {
    case 'draft':
    case 'hosted_check':
      return 'in_progress'
    case 'submitted':
    case 'checking':
      return 'being_checked'
    case 'needs_info':
      return 'more_needed'
    case 'in_review':
      return 'with_reviewer'
    case 'approved':
      // Written in the transaction that verifies the customer, so this
      // line is only reached with a record someone edited by hand
      return 'approved'
    case 'rejected':
      return application.retryAllowed ? 'declined_can_retry' : 'declined_final'
    case 'expired':
      return 'expired'
  }
}

/** What the person can do next. */
export const ONBOARDING_ACTIONS = [
  /** Open the form for a first application. */
  'start',
  /** Go on where they stopped: review and send, or finish the check. */
  'continue',
  /** Answer the question that was asked, and send again. */
  'provide_info',
  /** Open the form for a new application. */
  'start_again',
] as const
export type OnboardingAction = (typeof ONBOARDING_ACTIONS)[number]

/** How a status reads at a glance. The interface maps it to a colour. */
export type OnboardingTone =
  'neutral' | 'info' | 'attention' | 'success' | 'danger'

export interface OnboardingStatusCopy {
  /** Two or three words, for a badge. */
  label: string
  title: string
  body: string
  /** What the person can do next, or null when it is not their turn. */
  action: { kind: OnboardingAction; label: string } | null
  tone: OnboardingTone
}

/**
 * What each status says to the person: a title, a sentence or two, and
 * the one thing they can do next, if anything.
 */
export const ONBOARDING_STATUS_COPY: Record<
  OnboardingStatus,
  OnboardingStatusCopy
> = {
  not_started: {
    label: 'Not started',
    title: 'Verify your identity',
    body: 'Answer a few questions and finish a short identity check. Until then you can look around, and you cannot move money.',
    action: { kind: 'start', label: 'Start' },
    tone: 'neutral',
  },
  in_progress: {
    label: 'In progress',
    title: 'Finish your application',
    body: 'You have started. Continue where you left off.',
    action: { kind: 'continue', label: 'Continue' },
    tone: 'info',
  },
  being_checked: {
    label: 'Being checked',
    title: 'We are checking your details',
    body: 'This usually takes less than a minute. There is nothing for you to do, and this page updates by itself.',
    action: null,
    tone: 'info',
  },
  more_needed: {
    label: 'More needed',
    title: 'We need one more thing',
    body: 'The check asked one more question. Answer it and send your application again.',
    action: { kind: 'provide_info', label: 'Answer now' },
    tone: 'attention',
  },
  with_reviewer: {
    label: 'With a reviewer',
    title: 'A reviewer is looking at your application',
    body: 'A member of our team decides this one by hand, so it can take longer. There is nothing for you to do.',
    action: null,
    tone: 'info',
  },
  approved: {
    label: 'Verified',
    title: 'Your identity is verified',
    body: 'You can now move money. Withdrawals also ask for a code from an authenticator app.',
    action: null,
    tone: 'success',
  },
  declined_can_retry: {
    label: 'Declined',
    title: 'We could not verify your identity',
    body: 'This application was declined. You can start a new one.',
    action: { kind: 'start_again', label: 'Start again' },
    tone: 'danger',
  },
  declined_final: {
    label: 'Declined',
    title: 'We could not verify your identity',
    body: 'This application was declined, and we cannot take a new one. Contact support if you think this is a mistake.',
    action: null,
    tone: 'danger',
  },
  expired: {
    label: 'Expired',
    title: 'Your identity check ran out of time',
    body: 'The check was not finished in time, so it was closed. Start a new application to try again.',
    action: { kind: 'start_again', label: 'Start again' },
    tone: 'attention',
  },
}

/**
 * Whether something other than the person can move the application on
 * from here: the provider, the background work or a reviewer. The page
 * then asks the server again by itself, less often the longer nothing
 * happens (pollInterval in src/lib/api/polling.ts). In every other
 * status the next change is the person's own, or there is none.
 */
export function onboardingMovesByItself(
  status: OnboardingStatus | undefined,
  state: ApplicationState | undefined
): boolean {
  switch (status) {
    case 'being_checked':
    case 'with_reviewer':
      return true
    case 'in_progress':
      // A draft only changes when the person changes it. An open check
      // changes when they finish it on the provider's page.
      return state === 'hosted_check'
    default:
      return false
  }
}

/**
 * What one move of an application says on the customer's timeline, or
 * null for a move the customer is not shown. `latest` is whether it is
 * the last move so far: a step that is over reads as done, and the one
 * the application is in now reads by how it stands.
 *
 * Nothing of the move itself gets through. The words are fixed here,
 * so a reason code or the name of a member of staff cannot leak. The
 * state of the step is the status the person is shown, never the state
 * the product keeps: `checking` is `being_checked`, `in_review` is
 * `with_reviewer`. `application` is the one the moves belong to, for
 * whether a decline lets the person try again.
 */
export function describeApplicationMove(
  toState: string,
  latest: boolean,
  application: Pick<ApplicationFacts, 'retryAllowed'>
): TimelineDescription | null {
  const words = applicationWords(toState, latest)
  if (words === null) return null
  const state = onboardingStatusOf({
    // The step's own status, whatever the customer record says now
    customer: { verifiedAt: null },
    application: {
      state: toState as ApplicationState,
      retryAllowed: application.retryAllowed,
    },
  })
  return { state, ...words }
}

type Words = Omit<TimelineDescription, 'state'>

function applicationWords(toState: string, latest: boolean): Words | null {
  const done = (title: string): Words => ({ title, tone: 'done' })
  switch (toState as ApplicationState) {
    case 'draft':
      return latest
        ? { title: 'Application started', tone: 'current' }
        : done('Application started')
    case 'submitted':
      return latest
        ? {
            title: 'Answers sent',
            description: 'Your identity check is being set up.',
            tone: 'current',
          }
        : done('Answers sent')
    case 'hosted_check':
      return latest
        ? {
            title: 'Identity check opened',
            description: 'It is waiting for you to finish it.',
            tone: 'attention',
          }
        : done('Identity check opened')
    case 'checking':
      return latest
        ? {
            title: 'Identity check finished',
            description: 'Your details are being checked.',
            tone: 'current',
          }
        : done('Identity check finished')
    case 'needs_info':
      return latest
        ? {
            title: 'One more answer asked for',
            description: 'Answer it and send your application again.',
            tone: 'attention',
          }
        : done('One more answer asked for')
    case 'in_review':
      return latest
        ? {
            title: 'Passed to a reviewer',
            description: 'A member of our team is deciding.',
            tone: 'attention',
          }
        : done('Passed to a reviewer')
    case 'approved':
      return done('Identity verified')
    case 'rejected':
      return { title: 'Application declined', tone: 'failed' }
    case 'expired':
      return { title: 'Check ran out of time', tone: 'failed' }
    default:
      // A state this build does not know. Missing is better than wrong.
      return null
  }
}

/**
 * The steps still ahead of an application, for the end of the
 * timeline. They have not happened, so they are not in the log, and
 * the interface adds them with the tone `upcoming`.
 */
export function upcomingApplicationSteps(
  state: ApplicationState | null
): string[] {
  const send = 'Send your answers'
  const check = 'Finish the identity check'
  const decision = 'Decision'
  switch (state) {
    case null:
      return ['Answer a few questions', send, check, decision]
    case 'draft':
    case 'needs_info':
      return [send, check, decision]
    case 'submitted':
      return [check, decision]
    case 'hosted_check':
    case 'checking':
    case 'in_review':
      return [decision]
    case 'approved':
    case 'rejected':
    case 'expired':
      return []
  }
}
