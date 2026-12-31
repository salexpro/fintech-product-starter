import { StatusPill, type StatusPillStatus } from '@acme/ui'
import {
  TRANSFER_DISPLAY_LABELS,
  type CustomerTransferState,
} from '~domain/transfers/display'

// The kit's pills, in the transfer's own words
const PILL: Record<CustomerTransferState, StatusPillStatus> = {
  processing: 'processing',
  in_review: 'review',
  completed: 'settled',
  returned: 'failed',
  failed: 'failed',
  stopped: 'held',
}

/** The pill of a state, for a place that draws its own. */
export function transferPill(state: CustomerTransferState): {
  status: StatusPillStatus
  label: string
} {
  return { status: PILL[state], label: TRANSFER_DISPLAY_LABELS[state] }
}

/** Where a transfer stands, as the customer is told. */
export function TransferStatusPill({
  state,
  quiet,
}: {
  state: CustomerTransferState
  /** In a list (StatusPill). */
  quiet?: boolean
}) {
  return <StatusPill quiet={quiet} {...transferPill(state)} />
}
