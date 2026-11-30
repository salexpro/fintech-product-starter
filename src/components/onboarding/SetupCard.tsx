import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@acme/ui'
import {
  ONBOARDING_STATUS_COPY,
  type OnboardingStatus,
} from '~domain/onboarding/status'

import { ONBOARDING_BADGE_TONES } from './OnboardingStatusCard'

/** The heading and the words of the card for a status. */
function cardCopy(status: OnboardingStatus): { title: string; body: string } {
  const copy = ONBOARDING_STATUS_COPY[status]
  if (status === 'declined_final') {
    // There is nothing left to finish: say how it ended instead
    return {
      title: copy.title,
      body: `${copy.body} Without a verified identity, you can look around and cannot move money.`,
    }
  }
  return {
    title: 'Finish setting up',
    body: `${copy.title}. Until your identity is verified, you can look around and cannot move money.`,
  }
}

/**
 * The card on the overview for a customer who is not verified yet:
 * where their identity verification stands, in the same words as the
 * onboarding page, and the way there. The page shows it only when the
 * customer is not verified. After a decline that is final it asks for
 * nothing and says how the application ended.
 */
export function SetupCard({ status }: { status: OnboardingStatus }) {
  const copy = ONBOARDING_STATUS_COPY[status]
  const { title, body } = cardCopy(status)
  return (
    <Card data-status={status}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle as="h2">{title}</CardTitle>
          <Badge tone={ONBOARDING_BADGE_TONES[copy.tone]}>{copy.label}</Badge>
        </div>
        <CardDescription>{body}</CardDescription>
      </CardHeader>
      <Button asChild className="self-start">
        <Link href="/app/onboarding">
          {copy.action?.label ?? 'See where it stands'}
          <ArrowRight aria-hidden />
        </Link>
      </Button>
    </Card>
  )
}
