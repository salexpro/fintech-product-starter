import { describe, expect, it } from 'vitest'

import { permissionsFor } from '../authz/permissions'
import type { Role } from '../authz/roles'
import { CUSTOMER_STATUSES, type CustomerStatus } from './customer'
import {
  CUSTOMER_GATE_REASONS,
  customerActionGate,
  type CustomerGateInput,
} from './ops-gate'

const gate = (
  input: Partial<Omit<CustomerGateInput, 'permissions' | 'customer'>> & {
    status?: CustomerStatus
    role?: Role
  } = {}
) => {
  const { status = 'active', role = 'ops_admin', ...rest } = input
  return customerActionGate({
    customer: { status },
    permissions: permissionsFor([role]),
    actorId: 'staff',
    customerUserId: 'customer',
    ...rest,
  })
}

const reasonOf = (answer: ReturnType<typeof gate>['freeze']) =>
  answer.allowed ? null : answer.reason

describe('who may freeze an account and let it go on', () => {
  it.each([
    ['ops_reviewer', null, 'CUSTOMER_UNFREEZE_NOT_PERMITTED'],
    ['ops_admin', null, null],
    [
      'auditor',
      'CUSTOMER_FREEZE_NOT_PERMITTED',
      'CUSTOMER_UNFREEZE_NOT_PERMITTED',
    ],
    [
      'customer',
      'CUSTOMER_FREEZE_NOT_PERMITTED',
      'CUSTOMER_UNFREEZE_NOT_PERMITTED',
    ],
  ] as const)('is for %s', (role, freeze, unfreeze) => {
    expect(reasonOf(gate({ role, status: 'active' }).freeze)).toBe(freeze)
    expect(reasonOf(gate({ role, status: 'restricted' }).unfreeze)).toBe(
      unfreeze
    )
  })

  it('is never the customer', () => {
    const own = { actorId: 'same', customerUserId: 'same' }
    expect(reasonOf(gate(own).freeze)).toBe('CUSTOMER_OWN_RECORD')
    expect(reasonOf(gate({ ...own, status: 'restricted' }).unfreeze)).toBe(
      'CUSTOMER_OWN_RECORD'
    )
  })
})

describe('when', () => {
  it('follows from the status, whoever asks', () => {
    const reasons = Object.fromEntries(
      CUSTOMER_STATUSES.map((status) => {
        const { freeze, unfreeze } = gate({ status })
        return [status, [reasonOf(freeze), reasonOf(unfreeze)]]
      })
    )
    expect(reasons).toEqual({
      active: [null, 'CUSTOMER_NOT_FROZEN'],
      restricted: ['CUSTOMER_FROZEN', null],
      closed: ['CUSTOMER_CLOSED', 'CUSTOMER_CLOSED'],
    })
    // The status first: a role that may not act reads it as well
    expect(reasonOf(gate({ status: 'closed', role: 'auditor' }).freeze)).toBe(
      'CUSTOMER_CLOSED'
    )
  })
})

describe('in the demo', () => {
  it('leaves the people alone whom every visitor shares', () => {
    const answer = gate({ sharedPerson: 'Try it on somebody else.' }).freeze
    expect(answer).toEqual({
      allowed: false,
      reason: 'DEMO_PERSON_FIXED',
      message: 'Try it on somebody else.',
    })
  })

  it('is for the browser that started the customer', () => {
    const other = { record: 'theirs', caller: 'mine' }
    expect(reasonOf(gate({ journey: other }).freeze)).toBe('DEMO_OTHER_TOUR')
    expect(
      gate({ journey: { record: 'mine', caller: 'mine' } }).freeze.allowed
    ).toBe(true)
  })
})

it('says every refusal in a sentence', () => {
  for (const status of CUSTOMER_STATUSES) {
    for (const role of ['ops_admin', 'auditor'] as const) {
      for (const answer of Object.values(gate({ status, role }))) {
        if (answer.allowed) continue
        expect(CUSTOMER_GATE_REASONS).toContain(answer.reason)
        expect(answer.message).toMatch(/^[A-Z].*\.$/)
      }
    }
  }
})
