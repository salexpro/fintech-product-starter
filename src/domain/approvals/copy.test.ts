import { describe, expect, it } from 'vitest'

import {
  HOLD_RELEASE_NOTE_LABELS,
  HOLD_RELEASE_NOTES,
} from '../compliance/holds'
import { approvalCopy } from './copy'
import type { ApprovalAsk } from './request'

describe('approvalCopy, for the release of a hold', () => {
  type Payload = Extract<ApprovalAsk, { action: 'hold.release' }>['payload']
  const release = (payload: Payload) =>
    approvalCopy({ action: 'hold.release', payload })

  it('gives the reason of the person who asked, in words', () => {
    for (const note of HOLD_RELEASE_NOTES) {
      expect(release({ direction: 'out', note }).note).toBe(
        HOLD_RELEASE_NOTE_LABELS[note]
      )
    }
  })

  it('says so of a request from before a release needed a reason', () => {
    expect(release({ direction: 'out' }).note).toBe(
      'Asked for before a release needed a reason'
    )
  })

  it('says where the money can go next', () => {
    expect(release({ direction: 'out' }).effect).toContain('leave the platform')
    expect(release({ direction: 'in' }).effect).toContain(
      'reach the balance of the customer'
    )
  })
})
