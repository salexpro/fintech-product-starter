import { eq, sql } from 'drizzle-orm'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { customerAccountCode } from '~domain/ledger/accounts'
import { STALE_CLAIM_MS } from '~domain/outbox/events'
import { withTx } from '~server/db/client'
import { outboxEvents, transfers } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { createWithdrawal } from '~server/transfers/create'
import { runBackgroundWork } from '~server/work/run'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import type { TestDb } from '~test/setup/test-db'
import { ledgerActions } from '~test/setup/test-ledger'
import {
  createTigerBeetleDb,
  setTigerBeetleStore,
  tigerBeetleInfo,
} from '~test/setup/test-tigerbeetle'

import { health } from '../health'
import { closeLedger } from './client'

// What the walk acts out (walk.integration.test.ts), with a real process that
// is killed between its two writes

setTigerBeetleStore()

describe.skipIf(!tigerBeetleInfo)('a worker', () => {
  let t: TestDb
  const { snapshot } = ledgerActions(() => t)
  let clock = new Date('2026-05-04T09:00:00.000Z')

  beforeAll(async () => {
    t = await createTigerBeetleDb()
    setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => clock })
  })
  afterAll(async () => {
    setRouteRuntime(undefined)
    closeLedger()
    await t?.close()
  })

  /** Runs one step in a process, and kills it once TigerBeetle has it. */
  async function killAfterItPosted(...step: string[]) {
    const worker = spawn(
      process.execPath,
      [
        '--import=tsx',
        '--conditions=react-server',
        'test/support/hanging-worker.ts',
        clock.toISOString(),
        ...step,
      ],
      {
        env: { ...process.env, DATABASE_URL: t.url },
        stdio: ['ignore', 'pipe', 'inherit'],
      }
    )
    const [said] = await Promise.race([
      once(worker.stdout, 'data'),
      once(worker, 'exit'),
    ])
    expect(String(said)).toBe('TigerBeetle has it\n')
    worker.kill('SIGKILL')
    expect(await once(worker, 'exit')).toEqual([null, 'SIGKILL'])
  }

  it('that is killed between its two writes is made good by the next one', async () => {
    const { id: customerId } = await createTestCustomer(t)
    await fundTestCustomer(t, customerId, 100_00n)
    const code = customerAccountCode(customerId)
    const key = crypto.randomUUID()
    const locked = { 'USD|available': 60_00n, 'USD|locked': 40_00n }
    const states = async () =>
      (await t.db.select().from(transfers)).map(({ state }) => state)
    const work = async () => {
      clock = new Date(clock.getTime() + 10_000)
      await runBackgroundWork(t.db, {
        budgetMs: 20_000,
        workerId: `test:${crypto.randomUUID()}`,
        now: () => clock,
      })
    }

    // The request: a lock, and no record of it
    await killAfterItPosted(customerId, key)
    expect(await snapshot(code)).toEqual(locked)
    expect(await states()).toEqual([])

    await withTx(t.db, (tx) =>
      createWithdrawal(tx, {
        customerId,
        amount: 40_00n,
        fundingSourceId: 'fs_demo_checking',
        idempotencyKey: key,
        actor: { type: 'system' },
        now: clock,
      })
    )
    expect(await snapshot(code)).toEqual(locked)

    // Background work: the money is out, and the record does not say so
    while (!(await states()).includes('submitted')) await work()
    // The mock bank takes 20 seconds
    clock = new Date(clock.getTime() + 20_000)
    await work()
    await killAfterItPosted()
    expect(await snapshot(code)).toEqual({ 'USD|available': 60_00n })
    expect(await states()).toEqual(['submitted'])

    // The event is the dead worker's until its claim is old
    await work()
    expect(await states()).toEqual(['submitted'])
    const longAgo = sql`now() - ${STALE_CLAIM_MS + 1_000} * interval '1 millisecond'`
    await t.db
      .update(outboxEvents)
      .set({ claimedAt: longAgo, startedAt: longAgo })
      .where(eq(outboxEvents.status, 'processing'))
    await work()
    expect(await states()).toEqual(['settled'])
    expect(await snapshot(code)).toEqual({ 'USD|available': 60_00n })
    expect(await health(t.db)).toMatchObject({ ok: true })
  }, 60_000)
})
