import Link from 'next/link'

import { Typography } from '@acme/ui'
import { DEMO_PATH } from '~lib/auth/paths'
import { demoMode } from '~server/demo/mode'

const link =
  'rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring'

/** How a visitor makes a case of their own for each queue. */
const OWN_CASE = {
  home: 'The tour on the demo page brings a hold of your own.',
  holds:
    'To make a hold of your own, take the tour on the demo page: as Jordan, withdraw ACUSD to the Watched wallet.',
  identity:
    'To send an application of your own, start as a new customer on the demo page and choose "Send to a reviewer" in the sandbox check.',
  business:
    'To send an application of your own, start as a business on the demo page.',
  reconciliation:
    'The bank publishes a day once it is over, so what you move today is not here yet. The demo starts again every night.',
  approvals:
    'To make a request of your own, ask to release a hold of 100.00 or more as Riley, then approve it as Morgan. You play both people.',
  travelRule:
    'The tour on the demo page makes a record of your own. It is under All, since the exchange in it accepts by itself.',
} as const

/**
 * One line above a review queue of the console, in demo mode only. The
 * demo people are shared, so the cases the demo starts with are gone
 * once a visitor has decided them, and the next visitor finds an empty
 * queue. The line says so, and how to make a case of one's own.
 * Renders nothing otherwise.
 */
export function DemoQueueNote({ queue }: { queue: keyof typeof OWN_CASE }) {
  if (!demoMode()) return null
  return (
    <Typography variant="body-sm" tone="muted">
      In the demo every visitor works the same queues, so an earlier one may
      have decided what they started with. {OWN_CASE[queue]}{' '}
      <Link href={DEMO_PATH} className={link}>
        Open the demo page
      </Link>
      .
    </Typography>
  )
}
