import { ArrowRight } from 'lucide-react'

import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { BUSINESS_STATUS_COPY } from '~domain/business/status'
import type { CustomerKind } from '~domain/customers/customer'
import {
  ONBOARDING_STATUS_COPY,
  type OnboardingStatus,
} from '~domain/onboarding/status'

import { ONBOARDING_BADGE_TONES } from './OnboardingStatusCard'

const copyOf = (kind: CustomerKind) =>
  kind === 'business' ? BUSINESS_STATUS_COPY : ONBOARDING_STATUS_COPY

/** The heading and the words of the card for a status. */
function cardCopy(
  status: OnboardingStatus,
  kind: CustomerKind
): { title: string; body: string } {
  const copy = copyOf(kind)[status]
  const [who, verified] =
    kind === 'business'
      ? ['a verified business', 'your business']
      : ['a verified identity', 'your identity']
  if (status === 'declined_final') {
    // There is nothing left to finish: say how it ended instead
    return {
      title: copy.title,
      body: `${copy.body} Without ${who}, you can look around and cannot move money.`,
    }
  }
  return {
    title: 'Finish setting up',
    body: `${copy.title}. Until ${verified} is verified, you can look around and cannot move money.`,
  }
}

/**
 * The card on the overview for a customer who is not verified yet:
 * where their identity verification stands, in the same words as the
 * onboarding page, and the way there. The page shows it only when the
 * customer is not verified. After a decline that is final it asks for
 * nothing and says how the application ended.
 */
export function SetupCard({
  status,
  kind = 'person',
}: {
  status: OnboardingStatus
  /** A business has words and a page of its own. */
  kind?: CustomerKind
}) {
  const copy = copyOf(kind)[status]
  const { title, body } = cardCopy(status, kind)
  return (
    <Card data-status={status} padding="none" className="gap-4 p-4 sm:p-6">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle as="h2">{title}</CardTitle>
          <Badge tone={ONBOARDING_BADGE_TONES[copy.tone]}>{copy.label}</Badge>
        </div>
        <CardDescription>{body}</CardDescription>
      </CardHeader>
      <Button asChild className="self-start">
        <Link href={kind === 'business' ? '/app/business' : '/app/onboarding'}>
          {copy.action?.label ?? 'See where it stands'}
          <ArrowRight aria-hidden />
        </Link>
      </Button>
    </Card>
  )
}
