import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { AuditEntry } from '~domain/audit/types'
import { permissionsFor } from '~domain/authz/permissions'
import { writeAudit } from '~server/audit/write'
import { auditTrailSchema } from '~server/http/contracts/shared'
import { createMemoryAuth } from '~test/support/memory-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { auditTrail } from './audit-trail'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

const ADMIN = permissionsFor(['ops_admin'])

/** The trail as an admin reads it. */
async function trailOf(
  input: Omit<Parameters<typeof auditTrail>[1], 'permissions'>
) {
  const trail = await auditTrail(t.db, { ...input, permissions: ADMIN })
  if (!trail) throw new Error('An admin reads the audit log')
  return trail
}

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

    const { entries: trail, truncated } = await trailOf({
      targetType: 'transfer',
      targetId: mine,
    })
    expect(truncated).toBe(false)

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
    expect(auditTrailSchema.parse({ entries: trail, truncated })).toEqual({
      entries: trail,
      truncated,
    })
    expect(new Date(trail[0].at).toISOString()).toBe(trail[0].at)
  })

  it('names the people who acted, through the auth adapter, in one call', async () => {
    const memory = createMemoryAuth()
    const morgan = memory.addUser({ name: 'Morgan Diaz' })
    const findMany = vi.spyOn(memory.adapter.users, 'findMany')
    const find = vi.spyOn(memory.adapter.users, 'find')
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

    const { entries: trail } = await trailOf({
      targetType: 'transfer',
      targetId: transfer,
      auth: memory.adapter,
    })

    expect(trail.map((entry) => entry.actor)).toEqual([
      { type: 'operator', id: morgan.id, name: 'Morgan Diaz' },
      // A user the provider no longer has keeps their id
      { type: 'operator', id: 'user_gone', name: null },
    ])
    // Never one lookup per row, side by side on one connection
    expect(findMany).toHaveBeenCalledTimes(1)
    expect(find).not.toHaveBeenCalled()
  })

  it('says who the people in a change are, who did not act themselves, and leaves out the list when there are none', async () => {
    const memory = createMemoryAuth()
    const morgan = memory.addUser({ name: 'Morgan Diaz' })
    const findMany = vi.spyOn(memory.adapter.users, 'findMany')
    const transfer = target()
    await writeAudit(
      t.db,
      row(transfer, { after: { state: 'settled', requestedBy: morgan.id } })
    )
    await writeAudit(
      t.db,
      row(transfer, { after: { requestedBy: 'user_gone' } })
    )
    await writeAudit(t.db, row(transfer))

    const { entries } = await trailOf({
      targetType: 'transfer',
      targetId: transfer,
      auth: memory.adapter,
    })
    expect(entries.map(({ people }) => people)).toEqual([
      [{ id: morgan.id, name: 'Morgan Diaz' }],
      [{ id: 'user_gone', name: null }],
      undefined,
    ])
    // With the actors, in one call
    expect(findMany).toHaveBeenCalledTimes(1)
  })

  it('leaves out the actions a page does not want in its trail', async () => {
    const transfer = target()
    await writeAudit(t.db, row(transfer))
    await writeAudit(
      t.db,
      row(transfer, { action: 'transfers.transfer.unparked' })
    )
    const { entries, truncated } = await trailOf({
      targetType: 'transfer',
      targetId: transfer,
      except: ['transfers.transfer.parked'],
      limit: 1,
    })
    expect(entries.map(({ action }) => action)).toEqual([
      'transfers.transfer.unparked',
    ])
    // What was left out does not count as a row that was not sent
    expect(truncated).toBe(false)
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

    const {
      entries: [entry],
    } = await trailOf({ targetType: 'transfer', targetId: transfer })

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

  it('gives the latest rows, oldest first, and says rows were left out, past the limit', async () => {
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

    const cut = await trailOf({
      targetType: 'transfer',
      targetId: transfer,
      limit: 3,
    })
    expect(cut.entries.map((entry) => entry.changes[0].after)).toEqual([
      '3',
      '4',
      '5',
    ])
    expect(cut.truncated).toBe(true)

    // Exactly as many rows as the limit: nothing was left out
    const whole = await trailOf({
      targetType: 'transfer',
      targetId: transfer,
      limit: 5,
    })
    expect(whole.entries).toHaveLength(5)
    expect(whole.truncated).toBe(false)
  })

  it('answers an empty list for a record with no rows', async () => {
    expect(await trailOf({ targetType: 'order', targetId: target() })).toEqual({
      entries: [],
      truncated: false,
    })
  })

  it('is read only by the roles that read the audit log', async () => {
    const transfer = target()
    await writeAudit(t.db, row(transfer))
    const read = (roles: Parameters<typeof permissionsFor>[0]) =>
      auditTrail(t.db, {
        targetType: 'transfer',
        targetId: transfer,
        permissions: permissionsFor(roles),
      })

    // A reviewer reads transfers, and not what every member of staff did
    expect(await read(['ops_reviewer'])).toBeNull()
    expect(await read(['customer'])).toBeNull()
    expect(await read([])).toBeNull()
    for (const role of ['ops_admin', 'auditor'] as const) {
      expect((await read([role]))?.entries, role).toHaveLength(1)
    }
  })
})
