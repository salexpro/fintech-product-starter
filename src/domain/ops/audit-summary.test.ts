import { describe, expect, it } from 'vitest'

import { redact } from '../audit/redact'
import { AUDIT_SUMMARY_FIELDS, auditChanges, peopleIn } from './audit-summary'

describe('auditChanges', () => {
  it('shows the listed fields side by side, in the order of the list', () => {
    expect(
      auditChanges(
        { state: 'parked', reason: 'STATUS_CHECKS_EXHAUSTED' },
        { reason: 'PROVIDER_FAILED', state: 'failed' }
      )
    ).toEqual([
      { field: 'state', label: 'State', before: 'parked', after: 'failed' },
      {
        field: 'reason',
        label: 'Reason',
        before: 'STATUS_CHECKS_EXHAUSTED',
        after: 'PROVIDER_FAILED',
      },
    ])
  })

  it('shows a field one side has, with none on the other', () => {
    expect(auditChanges(null, { amount: '120.00', asset: 'USD' })).toEqual([
      { field: 'asset', label: 'Asset', before: null, after: 'USD' },
      { field: 'amount', label: 'Amount', before: null, after: '120.00' },
    ])
  })

  it('writes numbers, true and false, null and lists of plain values as text', () => {
    expect(
      auditChanges(
        { roles: ['customer'], value: false, attempts: 3 },
        { roles: ['customer', 'auditor'], value: true, attempts: null }
      )
    ).toEqual([
      { field: 'value', label: 'Value', before: 'No', after: 'Yes' },
      {
        field: 'roles',
        label: 'Roles',
        before: 'customer',
        after: 'customer, auditor',
      },
      { field: 'attempts', label: 'Attempts', before: '3', after: null },
    ])
  })

  it('leaves out every field that is not on the list', () => {
    const changes = auditChanges(
      { lastError: 'error: division by zero; via select * from transfers' },
      {
        providerRef: 'mock_payout_1',
        submission: { name: 'Jordan Lee', dateOfBirth: '1990-01-01' },
        detail: { body: '<xml>raw provider answer</xml>' },
        sessionId: 'sess_1',
        address: '0xabc',
      }
    )
    expect(changes).toEqual([])
  })

  it('never shows an object, even under a listed name', () => {
    expect(
      auditChanges(
        { state: 'open' },
        { state: { provider: { raw: 'payload' } }, reason: [{ deep: 1 }] }
      )
    ).toEqual([])
  })

  it('leaves out amounts kept as minor units, which read wrong without a scale', () => {
    expect(
      auditChanges(null, {
        quantity: '1500000',
        lockedAmount: '12345',
        filledAmount: '100',
        usdAmount: '5000',
      })
    ).toEqual([])
  })

  it('shortens a long text', () => {
    const [change] = auditChanges(null, { reason: 'A'.repeat(500) })
    expect(change.after).toHaveLength(123)
    expect(change.after?.endsWith('...')).toBe(true)
  })

  it('reads a row that is not an object as having no fields', () => {
    expect(auditChanges('text', [1, 2])).toEqual([])
    expect(auditChanges(undefined, undefined)).toEqual([])
  })

  it('shows a redacted value as redacted, never what was there', () => {
    const after = redact({ scope: 'ops:hold:release', token: 'secret-123' })
    expect(JSON.stringify(auditChanges(null, after))).not.toContain(
      'secret-123'
    )
  })

  it('tells the people in a row apart from everything else it holds', () => {
    const changes = auditChanges(
      { takenBy: 'user_a', state: 'open' },
      { takenBy: 'user_b', requestedBy: 'user_a', customerId: 'c-1' }
    )
    // Each once, before and after
    expect(peopleIn(changes).sort()).toEqual(['user_a', 'user_b'])
    expect(peopleIn(auditChanges(null, { state: 'open' }))).toEqual([])
  })

  it('names every field in a few plain words', () => {
    for (const label of Object.values(AUDIT_SUMMARY_FIELDS)) {
      expect(label).toMatch(/^[A-Z][a-z ]+$/)
    }
  })
})
