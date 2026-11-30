import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { REDACTED } from '~domain/audit/redact'
import { defineStateMachine } from '~domain/shared/state-machine'
import { withTx } from '~server/db/client'
import { stateTransitions } from '~server/db/schema'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { recordTransition, timelineOf, type TransitionInput } from './record'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

let counter = 0
const newId = () => {
  counter += 1
  return `tr_${counter}_${Date.now()}`
}

const record = (input: Partial<TransitionInput> & { aggregateId: string }) =>
  withTx(t.db, (tx) =>
    recordTransition(tx, {
      aggregateType: 'transfer',
      from: null,
      to: 'pending',
      actor: { type: 'user', id: 'user_jordan' },
      ...input,
    })
  )

describe('recordTransition', () => {
  it('stores the move, who made it and why', async () => {
    const aggregateId = newId()
    const row = await record({
      aggregateId,
      from: 'screening',
      to: 'held',
      reason: 'SCREENING_HOLD',
      detail: { rule: 'amount_over_limit' },
      actor: { type: 'system' },
      requestId: 'req_abc12345',
    })
    expect(row).toMatchObject({
      aggregateType: 'transfer',
      aggregateId,
      fromState: 'screening',
      toState: 'held',
      reason: 'SCREENING_HOLD',
      detail: { rule: 'amount_over_limit' },
      actorType: 'system',
      actorId: null,
      requestId: 'req_abc12345',
    })
    expect(typeof row.id).toBe('bigint')
    expect(row.createdAt).toBeInstanceOf(Date)
  })

  it('fills in the defaults for a first move with nothing else to say', async () => {
    const row = await record({ aggregateId: newId() })
    expect(row).toMatchObject({
      fromState: null,
      toState: 'pending',
      reason: null,
      detail: {},
      actorType: 'user',
      actorId: 'user_jordan',
      requestId: null,
    })
  })

  it('redacts the detail the way the audit log does', async () => {
    const row = await record({
      aggregateId: newId(),
      detail: {
        amount: 125_000n,
        submittedAt: new Date('2026-03-01T10:00:00.000Z'),
        destination: { accountNumber: '000123456789', label: 'Checking' },
        providerToken: 'tok_live_abc',
      },
    })
    expect(row.detail).toEqual({
      amount: '125000',
      submittedAt: '2026-03-01T10:00:00.000Z',
      destination: { accountNumber: REDACTED, label: 'Checking' },
      providerToken: REDACTED,
    })
    // Read it back as text: the secret is not in the database at all
    const { rows } = await t.db.execute<{ stored: string }>(
      sql`SELECT detail::text AS stored FROM state_transitions WHERE id = ${row.id}`
    )
    expect(rows[0].stored).not.toMatch(/000123456789|tok_live_abc/)
  })

  it('stores a detail that carries a NUL character, and does not lose the move over it', async () => {
    const aggregateId = newId()
    // What a provider might answer: a message with a byte Postgres
    // cannot keep in jsonb
    const row = await withTx(t.db, async (tx) => {
      const recorded = await recordTransition(tx, {
        aggregateType: 'transfer',
        aggregateId,
        from: 'submitted',
        to: 'failed',
        reason: 'PROVIDER_REJECTED',
        detail: {
          message: 'bad\u0000input',
          'odd\u0000key': true,
          // Text cut in the middle of a character outside the basic plane
          cut: 'half\ud83d',
        },
        actor: { type: 'system' },
      })
      // The transaction is still usable: the state change commits with it
      await tx.execute(sql`select 1`)
      return recorded
    })

    expect(row.detail).toEqual({
      message: 'bad\uFFFDinput',
      'odd\uFFFDkey': true,
      cut: 'half\uFFFD',
    })
    expect(await timelineOf(t.db, 'transfer', aggregateId)).toHaveLength(1)
  })

  it('is part of the transaction that makes the change', async () => {
    const aggregateId = newId()
    await expect(
      withTx(t.db, async (tx) => {
        await recordTransition(tx, {
          aggregateType: 'transfer',
          aggregateId,
          from: null,
          to: 'pending',
          actor: { type: 'system' },
        })
        throw new Error('the change failed')
      })
    ).rejects.toThrow('the change failed')
    expect(await timelineOf(t.db, 'transfer', aggregateId)).toEqual([])
  })

  it.each<[string, Partial<TransitionInput>]>([
    ['no aggregate type', { aggregateType: '' }],
    ['no aggregate id', { aggregateId: '' }],
    ['no state to go to', { to: '' }],
    ['an empty from state', { from: '' }],
    ['a reason that is a sentence', { reason: 'The bank said no' }],
    ['a reason in lower case', { reason: 'screening_hold' }],
  ])('refuses %s before it reaches the database', async (_, patch) => {
    await expect(
      record({ aggregateId: newId(), ...patch })
    ).rejects.toBeInstanceOf(RangeError)
  })

  it('records a move a state machine allowed, and not one it refused', async () => {
    const machine = defineStateMachine({
      name: 'transfer',
      states: ['pending', 'settled', 'failed'],
      initial: 'pending',
      transitions: { pending: ['settled', 'failed'] },
      terminal: ['settled', 'failed'],
    })
    const aggregateId = newId()
    const move = (from: 'pending' | 'settled', to: 'settled' | 'failed') =>
      withTx(t.db, async (tx) => {
        machine.assertTransition(from, to)
        return recordTransition(tx, {
          aggregateType: 'transfer',
          aggregateId,
          from,
          to,
          actor: { type: 'system' },
        })
      })

    await record({ aggregateId, to: machine.initial })
    await move('pending', 'settled')
    await expect(move('settled', 'failed')).rejects.toMatchObject({
      name: 'InvalidTransitionError',
      from: 'settled',
      to: 'failed',
    })
    expect(
      (await timelineOf(t.db, 'transfer', aggregateId)).map((row) => [
        row.fromState,
        row.toState,
      ])
    ).toEqual([
      [null, 'pending'],
      ['pending', 'settled'],
    ])
  })
})

describe('timelineOf', () => {
  it('gives the moves of one record, oldest first', async () => {
    const aggregateId = newId()
    const other = newId()
    await record({ aggregateId })
    await record({ aggregateId: other })
    await record({ aggregateId, from: 'pending', to: 'screening' })
    await record({
      aggregateId,
      from: 'screening',
      to: 'failed',
      reason: 'SCREENING_REJECTED',
    })

    const timeline = await timelineOf(t.db, 'transfer', aggregateId)
    expect(timeline.map((row) => row.toState)).toEqual([
      'pending',
      'screening',
      'failed',
    ])
    expect(timeline.at(-1)?.reason).toBe('SCREENING_REJECTED')
    const ids = timeline.map((row) => row.id)
    expect([...ids].sort((a, b) => (a < b ? -1 : 1))).toEqual(ids)
  })

  it('keeps records of different kinds apart, even with one id', async () => {
    const aggregateId = newId()
    await record({ aggregateId, aggregateType: 'transfer' })
    await record({ aggregateId, aggregateType: 'order', to: 'open' })
    expect(
      (await timelineOf(t.db, 'order', aggregateId)).map((row) => row.toState)
    ).toEqual(['open'])
  })

  it('is empty for a record that never moved', async () => {
    expect(await timelineOf(t.db, 'transfer', 'no-such-transfer')).toEqual([])
  })
})

describe('state_transitions in the database', () => {
  it('rejects UPDATE', async () => {
    const row = await record({ aggregateId: newId() })
    const error = await pgError(
      t.db
        .update(stateTransitions)
        .set({ toState: 'settled' })
        .where(eq(stateTransitions.id, row.id))
    )
    expect(error.code).toBe('23001')
    expect(error.message).toMatch(/state_transitions is append-only: UPDATE/)

    const [after] = await t.db
      .select()
      .from(stateTransitions)
      .where(eq(stateTransitions.id, row.id))
    expect(after.toState).toBe('pending')
  })

  it('rejects DELETE', async () => {
    const row = await record({ aggregateId: newId() })
    const error = await pgError(
      t.db.delete(stateTransitions).where(eq(stateTransitions.id, row.id))
    )
    expect(error.code).toBe('23001')
    expect(error.message).toMatch(/state_transitions is append-only: DELETE/)

    const rows = await t.db
      .select()
      .from(stateTransitions)
      .where(eq(stateTransitions.id, row.id))
    expect(rows).toHaveLength(1)
  })

  it('rejects a delete of everything, too', async () => {
    await record({ aggregateId: newId() })
    const error = await pgError(t.db.delete(stateTransitions))
    expect(error.code).toBe('23001')
  })

  it('rejects an actor type and a reason outside the rules', async () => {
    const insert = (patch: { actorType?: string; reason?: string }) =>
      pgError(
        t.db.execute(sql`
          INSERT INTO state_transitions (aggregate_type, aggregate_id, to_state, reason, actor_type)
          VALUES ('transfer', 'raw_1', 'pending', ${patch.reason ?? null},
                  ${patch.actorType ?? 'system'})
        `)
      )
    expect((await insert({ actorType: 'robot' })).constraint).toBe(
      'state_transitions_actor_type_check'
    )
    expect((await insert({ reason: 'The bank said no' })).constraint).toBe(
      'state_transitions_reason_check'
    )
  })

  it('reads a timeline through its index', async () => {
    const { rows } = await t.db.execute<{ indexdef: string }>(
      sql`SELECT indexdef FROM pg_indexes WHERE indexname = 'state_transitions_aggregate_idx'`
    )
    expect(rows[0].indexdef).toMatch(/\(aggregate_type, aggregate_id, id\)/)
  })
})
