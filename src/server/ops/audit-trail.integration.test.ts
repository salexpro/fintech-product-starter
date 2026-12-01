import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { AuditEntry } from '~domain/audit/types'
import { writeAudit } from '~server/audit/write'
import { auditTrailEntrySchema } from '~server/http/contracts/shared'
import { createMemoryAuth } from '~test/support/memory-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { auditTrail } from './audit-trail'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

let count = 0
const target = () => {
  count += 1
  return `b5d7c1e2-0000-4000-8000-${String(count).padStart(12, '0')}`
}

const row = (
  transferId: string,
  overrides: Partial<AuditEntry> = {}
): AuditEntry => ({
  actor: { type: 'system' },
  action: 'transfers.transfer.parked',
  entity: { type: 'transfer', id: transferId },
  severity: 'high',
  trigger: 'system',
  before: { state: 'pending' },
  after: { state: 'parked', reason: 'STATUS_CHECKS_EXHAUSTED' },
  ...overrides,
})

describe('auditTrail', () => {
  it('lists the rows about one record, oldest first, and no other', async () => {
    const mine = target()
    const other = target()
    await writeAudit(
      t.db,
      row(mine, {
        actor: { type: 'user', id: 'user_jordan' },
        action: 'transfers.transfer.created',
        severity: 'medium',
        trigger: 'api',
        requestId: 'req_1',
        before: undefined,
        after: {
          kind: 'withdrawal',
          rail: 'ach',
          asset: 'USD',
          amount: '250.00',
        },
      })
    )
    await writeAudit(t.db, row(other))
    await writeAudit(t.db, row(mine))

    const trail = await auditTrail(t.db, {
      targetType: 'transfer',
      targetId: mine,
    })

    expect(trail.map((entry) => entry.action)).toEqual([
      'transfers.transfer.created',
      'transfers.transfer.parked',
    ])
    expect(trail[0]).toMatchObject({
      actor: { type: 'user', id: 'user_jordan', name: null },
      severity: 'medium',
      trigger: 'api',
      requestId: 'req_1',
      changes: [
        { field: 'kind', before: null, after: 'withdrawal' },
        { field: 'rail', before: null, after: 'ach' },
        { field: 'asset', before: null, after: 'USD' },
        { field: 'amount', before: null, after: '250.00' },
      ],
    })
    expect(trail[1]).toMatchObject({
      actor: { type: 'system', id: null, name: null },
      severity: 'high',
      requestId: null,
      changes: [
        { field: 'state', label: 'State', before: 'pending', after: 'parked' },
        {
          field: 'reason',
          before: null,
          after: 'STATUS_CHECKS_EXHAUSTED',
        },
      ],
    })
    expect(Number(trail[0].id)).toBeLessThan(Number(trail[1].id))
    // The shape a route sends, as the shared contract schema reads it
    expect(auditTrailEntrySchema.array().parse(trail)).toEqual(trail)
    expect(new Date(trail[0].at).toISOString()).toBe(trail[0].at)
  })

  it('names the people who acted, through the auth adapter', async () => {
    const memory = createMemoryAuth()
    const morgan = memory.addUser({ name: 'Morgan Diaz' })
    const transfer = target()
    await writeAudit(
      t.db,
      row(transfer, {
        actor: { type: 'operator', id: morgan.id },
        action: 'transfers.transfer.unparked',
        trigger: 'api',
      })
    )
    await writeAudit(
      t.db,
      row(transfer, { actor: { type: 'operator', id: 'user_gone' } })
    )

    const trail = await auditTrail(t.db, {
      targetType: 'transfer',
      targetId: transfer,
      auth: memory.adapter,
    })

    expect(trail.map((entry) => entry.actor)).toEqual([
      { type: 'operator', id: morgan.id, name: 'Morgan Diaz' },
      // A user the provider no longer has keeps their id
      { type: 'operator', id: 'user_gone', name: null },
    ])
  })

  it('never shows a secret, a provider answer or an error', async () => {
    const transfer = target()
    await writeAudit(
      t.db,
      row(transfer, {
        action: 'transfers.transfer.status_unreadable',
        after: {
          state: 'settled',
          reason: 'STATUS_UNREADABLE',
          password: 'hunter2',
          providerRef: 'mock_payout_77',
          provider: { body: '<answer>RAW-PROVIDER-PAYLOAD</answer>' },
          lastError: 'error: division by zero; via select * from transfers',
          detail: { iban: 'XX00 0000 0000 0000' },
        },
      })
    )

    const [entry] = await auditTrail(t.db, {
      targetType: 'transfer',
      targetId: transfer,
    })

    expect(entry.changes.map((change) => change.field)).toEqual([
      'state',
      'reason',
    ])
    const shown = JSON.stringify(entry)
    for (const hidden of [
      'hunter2',
      'mock_payout_77',
      'RAW-PROVIDER-PAYLOAD',
      'division by zero',
      'XX00',
      'redacted',
    ]) {
      expect(shown).not.toContain(hidden)
    }
  })

  it('gives the latest rows, oldest first, when there are more than the limit', async () => {
    const transfer = target()
    for (const attempt of [1, 2, 3, 4, 5]) {
      await writeAudit(
        t.db,
        row(transfer, {
          action: 'outbox.event.requeued',
          before: undefined,
          after: { attempts: attempt },
        })
      )
    }

    const trail = await auditTrail(t.db, {
      targetType: 'transfer',
      targetId: transfer,
      limit: 3,
    })

    expect(trail.map((entry) => entry.changes[0].after)).toEqual([
      '3',
      '4',
      '5',
    ])
  })

  it('answers an empty list for a record with no rows', async () => {
    expect(
      await auditTrail(t.db, { targetType: 'order', targetId: target() })
    ).toEqual([])
  })
})
