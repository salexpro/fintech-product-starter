import type { TimelineStep } from '@acme/ui'

import type { ApiTimelineEntry, ApiTransfer } from './transfer-queries'

/** The last step of each way money goes, as it reads before it is taken. */
const LAST_STEP = {
  deposit: 'Money arrives',
  bank: 'Money sent',
  chain: 'Confirmed',
} as const

/**
 * The steps of a transfer: those it has taken, and while it is on its way
 * the one still to come, in grey. One in review has none to come: how that
 * ends is not known.
 */
export function transferSteps(
  transfer: Pick<ApiTransfer, 'kind' | 'rail' | 'state'>,
  timeline: readonly ApiTimelineEntry[]
): TimelineStep[] {
  const steps: TimelineStep[] = timeline.map((entry) => ({
    id: entry.id,
    title: entry.title,
    description: entry.description,
    at: entry.at,
    tone: entry.tone,
  }))
  if (transfer.state === 'processing') {
    const last = transfer.kind === 'deposit' ? 'deposit' : transfer.rail
    steps.push({ id: 'to-come', title: LAST_STEP[last], tone: 'upcoming' })
  }
  return steps
}
