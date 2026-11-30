import { asc, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { REDACTED } from '~domain/audit/redact'
import type { AuditEntry } from '~domain/audit/types'
import { withTx } from '~server/db/client'
import { auditLog } from '~server/db/schema'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { writeAudit } from './write'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

const entry = (overrides: Partial<AuditEntry> = {}): AuditEntry => ({
  actor: { type: 'operator', id: 'op_riley' },
  action: 'system.switch.changed',
  entity: { type: 'system_switch', id: 'outbox_paused' },
  severity: 'high',
  trigger: 'manual',
  requestId: 'req_123',
  before: { value: false },
  after: { value: true },
  ...overrides,
})

describe('writeAudit', () => {
  it('stores who did what to which record, and the change', async () => {
    const row = await writeAudit(t.db, entry())
    expect(row).toMatchObject({
      actorType: 'operator',
      actorId: 'op_riley',
      action: 'system.switch.changed',
      entityType: 'system_switch',
      entityId: 'outbox_paused',
      severity: 'high',
      trigger: 'manual',
      requestId: 'req_123',
      before: { value: false },
      after: { value: true },
    })
    expect(typeof row.id).toBe('bigint')
    expect(row.at).toBeInstanceOf(Date)
  })

  it('fills in the defaults for a row from the system', async () => {
    const row = await writeAudit(t.db, {
      actor: { type: 'system' },
      action: 'outbox.event.dead',
      entity: { type: 'outbox_event', id: 'evt_1' },
      trigger: 'system',
    })
    expect(row).toMatchObject({
      actorId: null,
      severity: 'info',
      requestId: null,
      before: null,
      after: null,
    })
  })

  it('redacts sensitive keys before the row is written', async () => {
    const row = await writeAudit(
      t.db,
      entry({
        before: { email: 'jordan@example.org', password: 'old-password' },
        after: {
          email: 'jordan@example.org',
          password: 'new-password',
          bank: { accountNumber: '000123456789', label: 'Checking' },
          amount: 125_000n,
        },
      })
    )

    // Read it back as text: the secret is not in the database at all
    const { rows } = await t.db.execute<{ stored: string }>(
      sql`SELECT (before::text || after::text) AS stored FROM audit_log WHERE id = ${row.id}`
    )
    expect(rows[0].stored).not.toMatch(/old-password|new-password|000123456789/)
    expect(row.before).toEqual({
      email: 'jordan@example.org',
      password: REDACTED,
    })
    expect(row.after).toEqual({
      email: 'jordan@example.org',
      password: REDACTED,
      bank: { accountNumber: REDACTED, label: 'Checking' },
      amount: '125000',
    })
  })

  it('stores a change that carries a NUL character, and does not abort its transaction', async () => {
    const id = `nul_${Date.now()}`
    const row = await withTx(t.db, async (tx) => {
      const written = await writeAudit(
        tx,
        entry({
          entity: { type: 'system_switch', id },
          before: { note: 'was\u0000this' },
          after: { note: 'now\u0000that', 'odd\u0000key': [1, 'x\u0000'] },
        })
      )
      await tx.execute(sql`select 1`)
      return written
    })

    expect(row.before).toEqual({ note: 'was\uFFFDthis' })
    expect(row.after).toEqual({
      note: 'now\uFFFDthat',
      'odd\uFFFDkey': [1, 'x\uFFFD'],
    })
    const rows = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, id))
    expect(rows).toHaveLength(1)
  })

  it('is part of the transaction that makes the change', async () => {
    const id = `sw_${Date.now()}`
    await expect(
      withTx(t.db, async (tx) => {
        await writeAudit(tx, entry({ entity: { type: 'system_switch', id } }))
        throw new Error('the change failed')
      })
    ).rejects.toThrow('the change failed')
    const rows = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, id))
    expect(rows).toHaveLength(0)
  })

  it('keeps rows in the order they were written', async () => {
    const id = `ordered_${Date.now()}`
    for (const value of [1, 2, 3]) {
      await writeAudit(
        t.db,
        entry({ entity: { type: 'system_switch', id }, after: { value } })
      )
    }
    const rows = await t.db
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(eq(auditLog.entityId, id))
      .orderBy(asc(auditLog.id))
    expect(rows.map((row) => row.after)).toEqual([
      { value: 1 },
      { value: 2 },
      { value: 3 },
    ])
  })
})

describe('audit_log in the database', () => {
  it('rejects UPDATE', async () => {
    const row = await writeAudit(t.db, entry())
    const error = await pgError(
      t.db
        .update(auditLog)
        .set({ action: 'nothing.happened' })
        .where(eq(auditLog.id, row.id))
    )
    expect(error.code).toBe('23001')
    expect(error.message).toMatch(/audit_log is append-only: UPDATE/)

    const [after] = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.id, row.id))
    expect(after.action).toBe('system.switch.changed')
  })

  it('rejects DELETE', async () => {
    const row = await writeAudit(t.db, entry())
    const error = await pgError(
      t.db.delete(auditLog).where(eq(auditLog.id, row.id))
    )
    expect(error.code).toBe('23001')
    expect(error.message).toMatch(/audit_log is append-only: DELETE/)

    const rows = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.id, row.id))
    expect(rows).toHaveLength(1)
  })

  it('rejects a delete of everything, too', async () => {
    const error = await pgError(t.db.delete(auditLog))
    expect(error.code).toBe('23001')
  })

  it('rejects values outside the known lists', async () => {
    const insert = (patch: Record<string, string>) =>
      pgError(
        t.db.execute(sql`
          INSERT INTO audit_log (actor_type, action, entity_type, entity_id, severity, trigger)
          VALUES (${patch.actorType ?? 'system'}, 'x.y.z', 'thing', '1',
                  ${patch.severity ?? 'info'}, ${patch.trigger ?? 'system'})
        `)
      )
    expect((await insert({ actorType: 'robot' })).constraint).toBe(
      'audit_log_actor_type_check'
    )
    expect((await insert({ severity: 'urgent' })).constraint).toBe(
      'audit_log_severity_check'
    )
    expect((await insert({ trigger: 'magic' })).constraint).toBe(
      'audit_log_trigger_check'
    )
  })
})
