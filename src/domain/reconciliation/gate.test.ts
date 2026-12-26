import { describe, expect, it } from 'vitest'

import { permissionsFor } from '../authz/permissions'
import { isReasonCode } from '../shared/reason-code'
import {
  BREAK_TYPES,
  nextStepOf,
  reasonsFor,
  RESOLVE_REASONS,
  type BreakType,
  type NextStepFacts,
} from './break'
import {
  BREAK_GATE_REASONS,
  breakActionGate,
  type BreakGateInput,
} from './gate'

const input = (over: Partial<BreakGateInput> = {}): BreakGateInput => ({
  break: {
    state: 'open',
    type: 'unknown_at_bank',
    bankShort: true,
    recordEnded: false,
    cannotAsk: false,
    kept: false,
    booked: false,
  },
  hasOffset: true,
  permissions: permissionsFor(['ops_admin']),
  actorId: 'staff',
  customerUserId: 'customer',
  ...over,
})
const answers = (over: Partial<BreakGateInput> = {}) =>
  Object.fromEntries(
    Object.entries(breakActionGate(input(over))).map(([reason, answer]) => [
      reason,
      answer.allowed ? 'yes' : answer.reason,
    ])
  )
const ofType = (
  type: BreakType,
  bankShort = true,
  recordEnded = false,
  cannotAsk = false
) =>
  RESOLVE_REASONS.filter(
    (reason) =>
      breakActionGate(
        input({
          break: {
            state: 'open',
            type,
            bankShort,
            recordEnded,
            cannotAsk,
            kept: false,
            booked: false,
          },
        })
      )[reason].allowed
  )

describe('ending a break', () => {
  it('offers each type only the reasons that fit it', () => {
    expect(ofType('unknown_at_bank')).toEqual([
      'OFFSET_AT_BANK',
      'EXPLAINED_OUTSIDE',
    ])
    expect(ofType('duplicate_at_bank')).toEqual([
      'OFFSET_AT_BANK',
      'EXPLAINED_OUTSIDE',
    ])
    expect(ofType('amount_differs')).toEqual([
      'BANK_FEE_ACCEPTED',
      'EXPLAINED_OUTSIDE',
    ])
    // The bank has more than we booked: that is no fee
    expect(ofType('amount_differs', false)).toEqual(['EXPLAINED_OUTSIDE'])
    expect(ofType('not_at_bank')).toEqual(['EXPLAINED_OUTSIDE'])
    // Booked through its own flow, never waved through, while that flow
    // can still book it
    expect(ofType('not_in_ledger')).toEqual([])
    expect(ofType('not_in_ledger', true, true)).toEqual(['EXPLAINED_OUTSIDE'])
    // The return of a transfer the bank cannot be asked about
    expect(ofType('not_in_ledger', true, false, true)).toEqual([
      'EXPLAINED_OUTSIDE',
    ])
  })

  it('refuses a break that has ended, before anything else', () => {
    const ended = {
      state: 'cleared',
      type: 'unknown_at_bank',
      bankShort: true,
      recordEnded: false,
      cannotAsk: false,
      kept: false,
      booked: false,
    } as const
    expect(new Set(Object.values(answers({ break: ended })))).toEqual(
      new Set(['RECON_BREAK_NOT_OPEN'])
    )
  })

  it('refuses a reviewer, an auditor and the customer it is about', () => {
    for (const role of ['ops_reviewer', 'auditor'] as const) {
      expect(
        answers({ permissions: permissionsFor([role]) }).EXPLAINED_OUTSIDE
      ).toBe('RECON_RESOLVE_NOT_PERMITTED')
    }
    expect(answers({ customerUserId: 'staff' }).EXPLAINED_OUTSIDE).toBe(
      'RECON_OWN_CUSTOMER'
    )
    expect(answers({ customerUserId: null }).EXPLAINED_OUTSIDE).toBe('yes')
  })

  it('pairs only when there is a line to pair with', () => {
    expect(answers({ hasOffset: false })).toMatchObject({
      OFFSET_AT_BANK: 'RECON_NO_OFFSET_LINE',
      EXPLAINED_OUTSIDE: 'yes',
    })
  })

  it('answers with reason codes', () => {
    for (const reason of BREAK_GATE_REASONS) {
      expect(isReasonCode(reason)).toBe(true)
    }
  })
})

describe('the next step', () => {
  const facts: NextStepFacts = {
    type: 'not_in_ledger',
    bankShort: true,
    lineKind: 'return',
    transferState: 'parked',
    asking: false,
    hasOffset: false,
    recordEnded: false,
    cannotAsk: false,
    kept: false,
    booked: false,
    ledgerElsewhere: false,
  }

  it('is there for every type', () => {
    for (const type of BREAK_TYPES) {
      expect(nextStepOf({ ...facts, type })).toMatch(/\.$/)
    }
  })

  it('offers a fee only when the bank came out short', () => {
    const differs = { ...facts, type: 'amount_differs' as const }
    expect(nextStepOf(differs)).toMatch(/kept a fee/)
    expect(nextStepOf({ ...differs, bankShort: false })).not.toMatch(/fee/)
  })

  it('sends a person to what can still book the line, and to nothing that cannot', () => {
    expect(nextStepOf(facts)).toMatch(/resolve it/)
    expect(nextStepOf({ ...facts, booked: true })).toMatch(
      /has booked this movement since/
    )
    expect(
      nextStepOf({ ...facts, transferState: 'failed', recordEnded: true })
    ).toMatch(/has ended here/)
    expect(nextStepOf({ ...facts, transferState: 'settled' })).toMatch(
      /had stopped asking/
    )
    expect(
      nextStepOf({ ...facts, transferState: 'settled', asking: true })
    ).not.toMatch(/stopped asking/)
    const byHand = nextStepOf({
      ...facts,
      transferState: 'settled',
      cannotAsk: true,
    })
    expect(byHand).toMatch(/no reference to ask the bank by/)
    expect(byHand).not.toMatch(/asked once more/)
    const kept = { ...facts, transferState: 'settled', kept: true } as const
    expect(nextStepOf({ ...kept, lineKind: 'return' })).toMatch(
      /a person kept it settled/
    )
    expect(reasonsFor(kept)).toEqual(['EXPLAINED_OUTSIDE'])
    expect(nextStepOf({ ...facts, transferState: null })).toMatch(
      /Open the order/
    )
    expect(
      nextStepOf({ ...facts, transferState: null, recordEnded: true })
    ).toMatch(/order has ended/)
    expect(
      nextStepOf({ ...facts, type: 'amount_differs', ledgerElsewhere: true })
    ).toMatch(/in an earlier break/)
  })
})
