import { CirclePause } from 'lucide-react'

import { InfoCard } from '@acme/ui'

/**
 * Over every page of the app while the account is frozen: that it is paused,
 * what still works, and whom to ask. Never why, because it may be a case. The
 * words are those the API refuses with (INELIGIBLE_REASON_COPY).
 */
export function PausedLine() {
  return (
    <InfoCard
      tone="neutral"
      icon={<CirclePause />}
      className="mb-4 py-3 sm:mb-6"
    >
      <p className="text-fg">
        Your account is paused. You can see everything and move nothing.{' '}
        <a
          href="mailto:support@example.org"
          className="rounded-control text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          Contact support
        </a>
        .
      </p>
    </InfoCard>
  )
}
