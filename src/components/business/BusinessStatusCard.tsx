import { ArrowRight } from 'lucide-react'
import type { Ref } from 'react'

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
import { ONBOARDING_BADGE_TONES } from '~components/onboarding/OnboardingStatusCard'
import {
  CUSTOMER_KYB_REJECT_COPY,
  EXPIRY_COPY,
  KYB_CHANGE_REQUESTS,
} from '~domain/business/application'
import {
  BUSINESS_STATUS_COPY,
  businessMovesByItself,
} from '~domain/business/status'

import type { BusinessData } from './business-query'

const SUPPORT_HREF = 'mailto:support@example.org'

/** Where the form is on the page, for the link that jumps to it. */
export const BUSINESS_FORM_ANCHOR = 'details'

/**
 * Where the business stands, in the words of its status, and the one
 * thing the applicant can do next. Everything it shows came from the
 * server.
 */
export function BusinessStatusCard({
  view,
  formShown,
  headingRef,
  onStartAgain,
}: {
  view: BusinessData
  /** Whether the form is on the page already, under the card. */
  formShown: boolean
  /** Takes focus after a sending took the form away. */
  headingRef?: Ref<HTMLHeadingElement>
  onStartAgain: () => void
}) {
  const { status, application } = view
  const copy = BUSINESS_STATUS_COPY[status]
  const more = application?.requestedChange
    ? KYB_CHANGE_REQUESTS[application.requestedChange].toCustomer
    : application?.declineReason
      ? CUSTOMER_KYB_REJECT_COPY[application.declineReason]
      : application?.expiryReason
        ? EXPIRY_COPY[application.expiryReason]
        : null

  return (
    <Card data-status={status}>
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
        {more && <p className="text-body-sm font-medium text-fg">{more}</p>}
      </CardHeader>
      {businessMovesByItself(status) && (
        <div className="flex items-center gap-2 text-body-sm text-fg-muted">
          <LoadingSpinner size="sm" label={null} />
          <span>Waiting for the next step</span>
        </div>
      )}
      {status === 'approved' && (
        <Button asChild className="self-start">
          <Link href="/app/deposit">
            Make a deposit
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      )}
      {status === 'declined_final' && (
        <Button asChild variant="outline" className="self-start">
          <a href={SUPPORT_HREF}>Contact support</a>
        </Button>
      )}
      {copy.action?.kind === 'start_again' && !formShown && (
        <Button className="self-start" onClick={onStartAgain}>
          {copy.action.label}
        </Button>
      )}
      {status === 'more_needed' && formShown && (
        <Button asChild variant="outline" className="self-start">
          <a href={`#${BUSINESS_FORM_ANCHOR}`}>{copy.action?.label}</a>
        </Button>
      )}
    </Card>
  )
}
