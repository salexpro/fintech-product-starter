import { ArrowRight } from 'lucide-react'
import type { ReactNode, Ref } from 'react'

import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  LoadingSpinner,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import {
  CUSTOMER_DECLINE_REASON_COPY,
  type CustomerDeclineReason,
} from '~domain/onboarding/application'
import {
  ONBOARDING_STATUS_COPY,
  onboardingMovesByItself,
  type OnboardingStatus,
  type OnboardingTone,
} from '~domain/onboarding/status'

import type { OnboardingData } from './onboarding-query'

/** How each tone of a status looks as a badge. */
export const ONBOARDING_BADGE_TONES = {
  neutral: 'neutral',
  info: 'info',
  attention: 'warning',
  success: 'success',
  danger: 'danger',
} as const satisfies Record<OnboardingTone, string>

/** Where a person goes to ask about a decision, as the transfer failure card does. */
const SUPPORT_HREF = 'mailto:support@example.org'

/** Where the form is on the onboarding page, for a link that jumps to it. */
export const ANSWERS_ANCHOR = 'answers'

export interface OnboardingStatusCardProps {
  view: OnboardingData
  /**
   * Called for an action that happens on this page, such as "Start
   * again". An action that leads elsewhere is a link.
   */
  onStartAgain?: () => void
  /** Whether the form is on the page already, under the card. */
  formShown?: boolean
  /**
   * The card's heading, which takes focus from a script: the page moves
   * focus there after a write takes away the control that had it.
   */
  headingRef?: Ref<HTMLHeadingElement>
}

/**
 * Where the person stands with identity verification, in the words of
 * their status: a badge, a title, a sentence or two and the one thing
 * they can do next. While someone else has the next step it says that
 * the page is waiting, and the page asks the server again by itself.
 *
 * Everything it shows comes from the server's answer. It never shows a
 * status the server has not sent.
 */
export function OnboardingStatusCard({
  view,
  onStartAgain,
  formShown = false,
  headingRef,
}: OnboardingStatusCardProps) {
  const copy = ONBOARDING_STATUS_COPY[view.status]
  const application = view.application
  const waiting =
    onboardingMovesByItself(view.status, application?.state) &&
    !application?.checkUrl
  const reason = application?.declineReason as CustomerDeclineReason | null

  return (
    <Card data-status={view.status}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle
            as="h2"
            ref={headingRef}
            tabIndex={-1}
            className="outline-none"
          >
            {copy.title}
          </CardTitle>
          <Badge tone={ONBOARDING_BADGE_TONES[copy.tone]}>{copy.label}</Badge>
        </div>
        <CardDescription>{copy.body}</CardDescription>
        {reason && (
          <p className="text-body-sm text-fg">
            {CUSTOMER_DECLINE_REASON_COPY[reason]}
          </p>
        )}
      </CardHeader>
      {waiting && (
        <div className="flex items-center gap-2 text-body-sm text-fg-muted">
          <LoadingSpinner size="sm" label={null} />
          <span>Waiting for the next step</span>
        </div>
      )}
      <NextStep
        status={view.status}
        checkUrl={application?.checkUrl ?? null}
        formShown={formShown}
        onStartAgain={onStartAgain}
      />
    </Card>
  )
}

function NextStep({
  status,
  checkUrl,
  formShown,
  onStartAgain,
}: {
  status: OnboardingStatus
  checkUrl: string | null
  formShown: boolean
  onStartAgain?: () => void
}): ReactNode {
  const action = ONBOARDING_STATUS_COPY[status].action
  if (status === 'approved') {
    return (
      <Button asChild variant="outline" className="self-start">
        <Link href="/app">
          Go to your home page
          <ArrowRight aria-hidden />
        </Link>
      </Button>
    )
  }
  if (status === 'declined_final') {
    return (
      <Button asChild variant="outline" className="self-start">
        <a href={SUPPORT_HREF}>Contact support</a>
      </Button>
    )
  }
  if (!action) return null

  // The provider's check waits for the person, on its own page
  if (checkUrl) {
    return (
      <Button asChild className="self-start">
        <Link href={checkUrl}>
          Finish the identity check
          <ArrowRight aria-hidden />
        </Link>
      </Button>
    )
  }
  if (action.kind === 'start_again') {
    if (formShown || !onStartAgain) return null
    return (
      <Button className="self-start" onClick={onStartAgain}>
        {action.label}
      </Button>
    )
  }
  // Start, continue a draft, answer the question: all in the form
  if (!formShown) return null
  return (
    <Button asChild variant="outline" className="self-start">
      <a href={`#${ANSWERS_ANCHOR}`}>{action.label}</a>
    </Button>
  )
}
