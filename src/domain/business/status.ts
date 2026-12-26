import { isVerified, type CustomerFacts } from '../customers/customer'
import type {
  OnboardingStatus,
  OnboardingStatusCopy,
} from '../onboarding/status'
import type { TimelineDescription } from '../shared/timeline'
import type {
  BusinessApplicationFacts,
  BusinessApplicationState,
} from './application'

/**
 * What an applicant is shown of a business application: the nine
 * statuses of onboarding (src/domain/onboarding/status.ts), in words
 * for a business. They are never told who was flagged, or why.
 */

/** The status of a state, before the customer record is looked at. */
function statusOfState({
  state,
  retryAllowed,
}: BusinessApplicationFacts): OnboardingStatus {
  switch (state) {
    case 'draft':
      return 'in_progress'
    case 'submitted':
    case 'checking':
      return 'being_checked'
    case 'in_review':
      return 'with_reviewer'
    case 'needs_info':
      return 'more_needed'
    case 'approved':
      return 'approved'
    case 'rejected':
      return retryAllowed ? 'declined_can_retry' : 'declined_final'
    case 'expired':
      return 'expired'
  }
}

/**
 * Where a business stands. The customer record decides whether it is
 * verified, as it does for the rest of the product.
 */
export function businessStatusOf(facts: {
  customer: Pick<CustomerFacts, 'verifiedAt'>
  application: BusinessApplicationFacts | null
}): OnboardingStatus {
  if (isVerified(facts.customer)) return 'approved'
  return facts.application ? statusOfState(facts.application) : 'not_started'
}

export const BUSINESS_STATUS_COPY: Record<
  OnboardingStatus,
  OnboardingStatusCopy
> = {
  not_started: {
    label: 'Not started',
    title: 'Verify your business',
    body: 'Tell us about the company, yourself and who owns it. Until it is verified you can look around, and you cannot move money.',
    action: { kind: 'start', label: 'Start' },
    tone: 'neutral',
  },
  in_progress: {
    label: 'In progress',
    title: 'Finish your business application',
    body: 'What you saved is here. An application nobody touches for 30 days is closed.',
    action: { kind: 'continue', label: 'Continue' },
    tone: 'info',
  },
  being_checked: {
    label: 'Being checked',
    title: 'We are checking the business',
    body: 'The company and everyone you listed are being checked. There is nothing for you to do, and this page updates by itself.',
    action: null,
    tone: 'info',
  },
  more_needed: {
    label: 'More needed',
    title: 'We need you to change something',
    body: 'A reviewer looked at your application and asks for a change. Make it and send the application again within 30 days.',
    action: { kind: 'provide_info', label: 'Change it now' },
    tone: 'attention',
  },
  with_reviewer: {
    label: 'With a reviewer',
    title: 'A reviewer is looking at your application',
    body: 'A member of our team decides every business application, so it can take longer. There is nothing for you to do.',
    action: null,
    tone: 'info',
  },
  approved: {
    label: 'Verified',
    title: 'Your business is verified',
    body: 'It can now move money. Withdrawals also ask for a code from an authenticator app.',
    action: null,
    tone: 'success',
  },
  declined_can_retry: {
    label: 'Declined',
    title: 'We could not verify your business',
    body: 'This application was declined. You can start a new one.',
    action: { kind: 'start_again', label: 'Start again' },
    tone: 'danger',
  },
  declined_final: {
    label: 'Declined',
    title: 'We could not verify your business',
    body: 'This application was declined, and we cannot take a new one. Contact support if you think this is a mistake.',
    action: null,
    tone: 'danger',
  },
  expired: {
    label: 'Expired',
    title: 'Your application was closed',
    body: 'It was closed without a decision. You can start a new one.',
    action: { kind: 'start_again', label: 'Start again' },
    tone: 'attention',
  },
}

/** Whether someone other than the applicant has the next step. */
export const businessMovesByItself = (
  status: OnboardingStatus | undefined
): boolean => status === 'being_checked' || status === 'with_reviewer'

/**
 * What one move says on the applicant's timeline. The words are fixed
 * here, so no reason code, name or finding can leak.
 */
export function describeBusinessMove(
  toState: string,
  latest: boolean,
  application: Pick<BusinessApplicationFacts, 'retryAllowed'>
): TimelineDescription | null {
  const words = wordsOf(toState as BusinessApplicationState, latest)
  if (words === null) return null
  return {
    state: statusOfState({
      state: toState as BusinessApplicationState,
      retryAllowed: application.retryAllowed,
    }),
    ...words,
  }
}

type Words = Omit<TimelineDescription, 'state'>

function wordsOf(
  state: BusinessApplicationState,
  latest: boolean
): Words | null {
  const step = (
    title: string,
    tone: 'current' | 'attention',
    description?: string
  ): Words => (latest ? { title, tone, description } : { title, tone: 'done' })
  switch (state) {
    case 'draft':
      return step('Application started', 'current')
    case 'submitted':
      return step('Application sent', 'current', 'The checks are being set up.')
    case 'checking':
      return step(
        'Checks started',
        'current',
        'The company and the people are being checked.'
      )
    case 'in_review':
      return step(
        'Passed to a reviewer',
        'attention',
        'A member of our team is deciding.'
      )
    case 'needs_info':
      return step(
        'A change was asked for',
        'attention',
        'Make it and send your application again.'
      )
    case 'approved':
      return { title: 'Business verified', tone: 'done' }
    case 'rejected':
      return { title: 'Application declined', tone: 'failed' }
    case 'expired':
      return { title: 'Application closed', tone: 'failed' }
    default:
      // A state this build does not know. Missing is better than wrong.
      return null
  }
}

/** The steps still ahead, for the end of the timeline. */
export function upcomingBusinessSteps(
  state: BusinessApplicationState | null
): string[] {
  const steps = ['Send your application', 'Checks', 'A reviewer decides']
  switch (state) {
    case null:
      return ['Tell us about the business', ...steps]
    case 'draft':
    case 'needs_info':
      return steps
    case 'submitted':
      return steps.slice(1)
    case 'checking':
      return steps.slice(2)
    default:
      return []
  }
}
