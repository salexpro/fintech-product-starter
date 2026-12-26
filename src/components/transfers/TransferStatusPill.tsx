import { StatusPill, type StatusPillStatus } from '@acme/ui'
import {
  TRANSFER_DISPLAY_LABELS,
  type TransferDisplayState,
} from '~domain/transfers/display'

// The kit's pills, in the transfer's own words
const PILL: Record<TransferDisplayState, StatusPillStatus> = {
  processing: 'processing',
  in_review: 'review',
  completed: 'settled',
  returned: 'failed',
  failed: 'failed',
}

/** The pill of a state, for a place that draws its own. */
export function transferPill(state: TransferDisplayState): {
  status: StatusPillStatus
  label: string
} {
  return { status: PILL[state], label: TRANSFER_DISPLAY_LABELS[state] }
}

/** Where a transfer stands, as the customer is told. */
export function TransferStatusPill({ state }: { state: TransferDisplayState }) {
  return <StatusPill {...transferPill(state)} />
}
