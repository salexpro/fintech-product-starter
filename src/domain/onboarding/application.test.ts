import { describe, expect, it } from 'vitest'

import { isReasonCode } from '../shared/reason-code'
import { InvalidTransitionError } from '../shared/state-machine'
import {
  APPLICATION_REASONS,
  APPLICATION_STATES,
  applicationMachine,
  BACKGROUND_APPLICATION_STATES,
  CHECK_DEADLINE_MS,
  CUSTOMER_DECLINE_REASON_COPY,
  CUSTOMER_DECLINE_REASONS,
  customerDeclineReason,
  DECLINE_REASON_CODES,
  DECLINE_REASONS,
  EDITABLE_APPLICATION_STATES,
  isBackgroundApplication,
  isDeclineReason,
  isEditableApplication,
  isOpenApplication,
  isPastCheckDeadline,
  isPolledApplication,
  mayStartApplication,
  nextCheckDelayMs,
  OPEN_APPLICATION_STATES,
  POLLED_APPLICATION_STATES,
  type ApplicationState,
} from './application'

describe('the application machine', () => {
  it('has the nine states, and starts as a draft', () => {
    expect(APPLICATION_STATES).toEqual([
      'draft',
      'submitted',
      'hosted_check',
      'checking',
      'needs_info',
      'in_review',
      'approved',
      'rejected',
      'expired',
    ])
    expect(applicationMachine.initial).toBe('draft')
    expect(applicationMachine.terminal).toEqual([
      'approved',
      'rejected',
      'expired',
    ])
  })

  // The whole table, spelled out. A change to the machine has to
  // change this too, which is the point.
  const allowed: Record<ApplicationState, ApplicationState[]> = {
    draft: ['submitted'],
    submitted: ['hosted_check', 'expired'],
    hosted_check: [
      'checking',
      'approved',
      'needs_info',
      'in_review',
      'rejected',
      'expired',
    ],
    checking: ['approved', 'needs_info', 'in_review', 'rejected', 'expired'],
    needs_info: ['submitted'],
    in_review: ['approved', 'rejected'],
    approved: [],
    rejected: [],
    expired: [],
  }

  it.each(
    APPLICATION_STATES.flatMap((from) =>
      APPLICATION_STATES.map(
        (to) => [from, to, allowed[from].includes(to)] as const
      )
    )
  )('%s to %s: %s', (from, to, expected) => {
    expect(applicationMachine.canTransition(from, to)).toBe(expected)
    if (!expected) {
      expect(() => applicationMachine.assertTransition(from, to)).toThrow(
        InvalidTransitionError
      )
    }
  })

  it('sends an application that needs one more thing back to submitted', () => {
    expect(applicationMachine.next('needs_info')).toEqual(['submitted'])
  })

  it('leaves the decision of a review to staff: approved or rejected, nothing else', () => {
    expect(applicationMachine.next('in_review')).toEqual([
      'approved',
      'rejected',
    ])
  })

  it('never leaves a final state', () => {
    for (const state of applicationMachine.terminal) {
      expect(applicationMachine.next(state)).toEqual([])
    }
  })
})

describe('the groups of states', () => {
  it('count every state that is not final as open', () => {
    expect(OPEN_APPLICATION_STATES).toEqual([
      'draft',
      'submitted',
      'hosted_check',
      'checking',
      'needs_info',
      'in_review',
    ])
    for (const state of APPLICATION_STATES) {
      expect(isOpenApplication(state)).toBe(
        OPEN_APPLICATION_STATES.includes(state)
      )
    }
  })

  it('let the person change their answers in a draft and when more is needed', () => {
    expect(EDITABLE_APPLICATION_STATES).toEqual(['draft', 'needs_info'])
    expect(isEditableApplication('draft')).toBe(true)
    expect(isEditableApplication('checking')).toBe(false)
  })

  it('ask the provider while its check is open or deciding', () => {
    expect(POLLED_APPLICATION_STATES).toEqual(['hosted_check', 'checking'])
    expect(isPolledApplication('hosted_check')).toBe(true)
    expect(isPolledApplication('in_review')).toBe(false)
  })

  it('name the states background work moves on', () => {
    expect(BACKGROUND_APPLICATION_STATES).toEqual([
      'submitted',
      'hosted_check',
      'checking',
    ])
    // A person moves these, so nothing in the background does
    for (const state of ['draft', 'needs_info', 'in_review'] as const) {
      expect(isBackgroundApplication(state)).toBe(false)
    }
  })

  it('only poll and only edit an application that is open', () => {
    for (const state of [
      ...POLLED_APPLICATION_STATES,
      ...EDITABLE_APPLICATION_STATES,
      ...BACKGROUND_APPLICATION_STATES,
    ]) {
      expect(isOpenApplication(state)).toBe(true)
    }
  })
})

describe('mayStartApplication', () => {
  it('lets a customer with no application start one', () => {
    expect(mayStartApplication(null)).toBe(true)
  })

  it.each(OPEN_APPLICATION_STATES)(
    'refuses a second application while one is %s',
    (state) => {
      for (const retryAllowed of [true, false]) {
        expect(mayStartApplication({ state, retryAllowed })).toBe(false)
      }
    }
  )

  it('follows the decline: a new one only when it allows it', () => {
    expect(mayStartApplication({ state: 'rejected', retryAllowed: true })).toBe(
      true
    )
    expect(
      mayStartApplication({ state: 'rejected', retryAllowed: false })
    ).toBe(false)
  })

  it('always allows a new one after an expiry', () => {
    for (const retryAllowed of [true, false]) {
      expect(mayStartApplication({ state: 'expired', retryAllowed })).toBe(true)
    }
  })

  it('refuses after an approval', () => {
    expect(mayStartApplication({ state: 'approved', retryAllowed: true })).toBe(
      false
    )
  })
})

describe('the decline reasons', () => {
  it('are reason codes, each with a label and a rule for trying again', () => {
    expect(DECLINE_REASON_CODES.length).toBeGreaterThan(0)
    for (const code of DECLINE_REASON_CODES) {
      expect(isReasonCode(code)).toBe(true)
      expect(DECLINE_REASONS[code].label).not.toBe('')
      expect(typeof DECLINE_REASONS[code].retryAllowed).toBe('boolean')
    }
  })

  it('have at least one that allows another try and one that does not', () => {
    const flags = DECLINE_REASON_CODES.map(
      (code) => DECLINE_REASONS[code].retryAllowed
    )
    expect(flags).toContain(true)
    expect(flags).toContain(false)
  })

  it('tell a reason from any other value', () => {
    expect(isDeclineReason('DOCUMENT_UNREADABLE')).toBe(true)
    for (const value of ['document_unreadable', 'toString', '', null, 1]) {
      expect(isDeclineReason(value)).toBe(false)
    }
  })

  it('show the customer exactly the reasons marked for them', () => {
    const marked = DECLINE_REASON_CODES.filter(
      (code) => DECLINE_REASONS[code].shownToCustomer
    )
    expect([...CUSTOMER_DECLINE_REASONS].sort()).toEqual([...marked].sort())
    for (const code of CUSTOMER_DECLINE_REASONS) {
      expect(customerDeclineReason(code)).toBe(code)
      expect(CUSTOMER_DECLINE_REASON_COPY[code]).toMatch(/\.$/)
    }
  })

  it('keep the rest inside: fraud, risk policy and any code it does not know', () => {
    for (const code of [
      'SUSPECTED_FRAUD',
      'OUTSIDE_RISK_POLICY',
      'PROVIDER_REJECTED',
      'CHECK_EXPIRED',
      'toString',
      null,
    ]) {
      expect(customerDeclineReason(code)).toBeNull()
    }
  })

  it('never show a reason that ends the relationship', () => {
    for (const code of CUSTOMER_DECLINE_REASONS) {
      expect(DECLINE_REASONS[code].retryAllowed).toBe(true)
    }
  })
})

describe('the reasons of the flow itself', () => {
  it('are reason codes, and none is a decline reason', () => {
    for (const code of Object.values(APPLICATION_REASONS)) {
      expect(isReasonCode(code)).toBe(true)
      expect(isDeclineReason(code)).toBe(false)
    }
  })
})

describe('nextCheckDelayMs', () => {
  it('asks every three seconds at first', () => {
    for (const attempt of [0, 1, 10, 19]) {
      expect(nextCheckDelayMs(attempt)).toBe(3_000)
    }
  })

  it('slows down, and never waits longer than a minute', () => {
    expect(nextCheckDelayMs(20)).toBe(15_000)
    expect(nextCheckDelayMs(39)).toBe(15_000)
    expect(nextCheckDelayMs(40)).toBe(60_000)
    expect(nextCheckDelayMs(10_000)).toBe(60_000)
  })

  it('never gets shorter as the attempts go up', () => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      expect(nextCheckDelayMs(attempt + 1)).toBeGreaterThanOrEqual(
        nextCheckDelayMs(attempt)
      )
    }
  })

  it('gives up long after any single wait', () => {
    expect(CHECK_DEADLINE_MS).toBeGreaterThan(nextCheckDelayMs(10_000) * 60)
  })

  it('is past the deadline from seven days after the sending, and never before one', () => {
    const sent = new Date('2026-03-02T09:00:00.000Z')
    const after = (ms: number) => new Date(sent.getTime() + ms)
    expect(isPastCheckDeadline(sent, after(CHECK_DEADLINE_MS - 1))).toBe(false)
    expect(isPastCheckDeadline(sent, after(CHECK_DEADLINE_MS))).toBe(true)
    expect(isPastCheckDeadline(null, after(CHECK_DEADLINE_MS * 10))).toBe(false)
  })
})
