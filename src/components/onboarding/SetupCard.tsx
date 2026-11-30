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

/**
 * The card on the overview for a customer who is not verified yet:
 * where their identity verification stands, in the same words as the
 * onboarding page, and the way there. The page shows it only when the
 * customer is not verified.
 */
export function SetupCard({ status }: { status: OnboardingStatus }) {
  const copy = ONBOARDING_STATUS_COPY[status]
  return (
    <Card data-status={status}>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle as="h2">Finish setting up</CardTitle>
          <Badge tone={ONBOARDING_BADGE_TONES[copy.tone]}>{copy.label}</Badge>
        </div>
        <CardDescription>
          {copy.title}. Until your identity is verified, you can look around and
          cannot move money.
        </CardDescription>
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
