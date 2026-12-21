import 'server-only'

import type { TravelRuleReviewReason } from '~domain/travel-rule/record'
import { writeAudit } from '~server/audit/write'
import type { Tx } from '~server/db/client'

import { moveRecord, type RecordMove, type TravelRuleRecord } from './store'

/**
 * Leaves a record for a person. The send stays where it is with its
 * money locked, and its customer keeps reading "processing". An audit
 * row says that there is work for someone.
 */
export async function openReview(
  tx: Tx,
  record: TravelRuleRecord,
  input: {
    reason: TravelRuleReviewReason
    now: Date
    changes?: RecordMove['changes']
  }
): Promise<void> {
  await moveRecord(tx, record, {
    to: 'in_review',
    reason: input.reason,
    changes: {
      ...input.changes,
      reviewReason: input.reason,
      reviewAt: input.now,
    },
  })
  await writeAudit(tx, {
    actor: { type: 'system' },
    action: 'transfers.travel_rule.review_opened',
    entity: { type: 'transfer', id: record.transferId },
    severity: 'medium',
    trigger: 'system',
    before: { state: record.state },
    after: { state: 'in_review', reason: input.reason },
  })
}
