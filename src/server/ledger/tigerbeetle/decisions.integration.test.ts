import { eq } from 'drizzle-orm'
import type { Client } from 'tigerbeetle-node'
import { CreateTransferStatus } from 'tigerbeetle-node/dist/bindings.js'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { customerAccountCode } from '~domain/ledger/accounts'
import { buyLocked } from '~domain/ledger/templates'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { pollConversion } from '~server/conversions/progress'
import { withTx, type Tx } from '~server/db/client'
import { ledgerTurns } from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { applyBrokerOrder } from '~server/orders/progress'
import { lockOrder } from '~server/orders/store'
import type { OutboxEvent } from '~server/outbox/handlers'
import type { BrokerOrder } from '~server/providers/broker'
import {
  createMockIssuer,
  issuerProvider,
  type IssuerStatus,
} from '~server/providers/issuer'
import { clearScreened } from '~server/transfers/clear'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import { onTransferCreated } from '~server/transfers/handlers'
import {
  failTransfer,
  lockTransfer,
  moveTransfer,
  parkTransfer,
  settleTransfer,
  unparkTransfer,
  type Transfer,
} from '~server/transfers/moves'
import {
  executeTravelRuleDecision,
  type TravelRuleDecision,
} from '~server/travel-rule/ops'
import { lockRecord } from '~server/travel-rule/store'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import type { TestDb } from '~test/setup/test-db'
import { ledgerActions } from '~test/setup/test-ledger'
import { placeTestOrder, submitTestConversion } from '~test/setup/test-orders'
import { reviewedTestSend } from '~test/setup/test-transfer'
import {
  createTigerBeetleDb,
  onNextChain,
  setTigerBeetleStore,
  tigerBeetleInfo,
} from '~test/setup/test-tigerbeetle'
import { openClient } from '~test/support/tigerbeetle-clients'
import {
  startProxy,
  type TigerBeetleProxy,
} from '~test/support/tigerbeetle-proxy'

import { LedgerAheadError } from '../errors'
import { health } from '../health'
import { postNew } from '../post'
import { closeLedger, tigerBeetle } from './client'

// Two runs of a flow that start from the same committed state and decide
// differently. The first is lost: its transaction in Postgres is gone, and
// its chain is still on the way to TigerBeetle. One of the two may land

setTigerBeetleStore()

type Decision = (tx: Tx) => Promise<unknown>

/** Two decisions that rule each other out, and whose balances they move. */
interface Pair {
  code: string
  /** The one whose transaction is lost. */
  lost: Decision
  other: Decision
}

const now = new Date('2026-05-04T09:00:00.000Z')
const system = { type: 'system' } as const

let t: TestDb
/** The way of a run that is lost, and its client. The others have their own. */
let slow: TigerBeetleProxy
let client: Client
const { snapshot } = ledgerActions(() => t)

/** A customer with two of them, so that one can take the money of the other. */
async function customerWith<Made>(
  make: (customerId: string) => Promise<Made>
): Promise<{ code: string; made: Made }> {
  const { id } = await createTestCustomer(t)
  const made = await make(id)
  await make(id)
  return { code: customerAccountCode(id), made }
}

/** The same two, with the other one lost. */
const reversed =
  (make: () => Promise<Pair>): (() => Promise<Pair>) =>
  async () => {
    const pair = await make()
    return { ...pair, lost: pair.other, other: pair.lost }
  }

/** What `decide` does to a transfer, once it is locked. */
const onTransfer =
  (
    id: string,
    decide: (tx: Tx, transfer: Transfer) => Promise<unknown>
  ): Decision =>
  async (tx) =>
    decide(tx, (await lockTransfer(tx, id))!)

const fail = (id: string) =>
  onTransfer(id, (tx, transfer) =>
    failTransfer(tx, transfer, {
      to: 'failed',
      reason: TRANSFER_REASONS.provider_failed,
      now,
    })
  )

/** A withdrawal of 400 dollars, cleared for the payout and moved on. */
const clearedWithdrawal = (
  move: (tx: Tx, transfer: Transfer) => Promise<unknown>
) =>
  customerWith(async (customerId) => {
    await fundTestCustomer(t, customerId, 500_00n)
    return withTx(t.db, async (tx) => {
      const { transfer } = await createWithdrawal(tx, {
        customerId,
        amount: 400_00n,
        fundingSourceId: 'fs_demo_savings',
        actor: system,
        now,
      })
      await clearScreened(tx, transfer, {})
      await onTransfer(transfer.id, move)(tx)
      return transfer.id
    })
  })

/** With the bank: it is settled, or it fails and is given back. */
async function withdrawal(): Promise<Pair> {
  const { code, made } = await clearedWithdrawal((tx, transfer) =>
    moveTransfer(tx, transfer, {
      to: 'submitted',
      changes: { providerReference: transfer.id },
    })
  )
  return {
    code,
    lost: onTransfer(made, (tx, transfer) => settleTransfer(tx, transfer, now)),
    other: fail(made),
  }
}

/** Parked: a person fails it, or sends it to the bank again. */
async function parkedPayout(): Promise<Pair> {
  const { code, made } = await clearedWithdrawal((tx, transfer) =>
    parkTransfer(tx, transfer, {
      reason: TRANSFER_REASONS.provider_retries_exhausted,
      now,
    })
  )
  const unpark = (to: 'failed' | 'submitting') =>
    onTransfer(made, (tx, transfer) =>
      unparkTransfer(tx, transfer, { to, actor: system, now })
    )
  return { code, lost: unpark('failed'), other: unpark('submitting') }
}

/** In review: a person rejects it, or approves it for the payout. */
async function send(): Promise<Pair> {
  const { code, made } = await customerWith((customerId) =>
    reviewedTestSend(t, { customerId, now })
  )
  const decide = (decision: TravelRuleDecision) =>
    onTransfer(made.id, async (tx, transfer) =>
      executeTravelRuleDecision(tx, {
        transfer,
        record: (await lockRecord(tx, transfer.id))!,
        decision,
        actorId: 'usr_test_operator',
        now,
        requestId: 'test',
      })
    )
  return {
    code,
    lost: decide({ action: 'reject', note: 'DETAILS_NOT_CONFIRMED' }),
    other: decide({ action: 'approve', note: 'RECIPIENT_VERIFIED' }),
  }
}

/** Just made: the bank takes it, or it fails with nothing to undo. */
async function deposit(): Promise<Pair & { made: string }> {
  const { code, made } = await customerWith((customerId) =>
    withTx(t.db, async (tx) => {
      const { transfer } = await createDeposit(tx, {
        customerId,
        amount: 400_00n,
        fundingSourceId: 'fs_demo_checking',
        actor: system,
        now,
      })
      return transfer.id
    })
  )
  const event = { aggregateId: made, attempt: 1 } as OutboxEvent
  return {
    code,
    made,
    lost: (tx) => onTransferCreated(tx, event, { maxAttempts: 2 }),
    other: fail(made),
  }
}

/** Settled and sent back late: a person takes it back, or lets it stand. */
async function lateReturn(): Promise<Pair> {
  const { code, made, lost: submit } = await deposit()
  await withTx(t.db, submit)
  await withTx(
    t.db,
    onTransfer(made, async (tx, transfer) =>
      parkTransfer(tx, await settleTransfer(tx, transfer, now), {
        reason: TRANSFER_REASONS.late_return_uncovered,
        now,
      })
    )
  )
  const unpark = (to: 'returned' | 'settled') =>
    onTransfer(made, (tx, transfer) =>
      unparkTransfer(tx, transfer, { to, actor: system, now })
    )
  return { code, lost: unpark('returned'), other: unpark('settled') }
}

/**
 * With the broker. `hear` takes in an answer that has these fills, each a
 * quarter of the order at its limit price, or at `times` that.
 */
async function brokerOrder(times = 1n) {
  const { code, made } = await customerWith((customerId) =>
    placeTestOrder(t, { now, customerId, stuck: false })
  )
  const hear =
    (status: BrokerOrder['status'], ...fillIds: string[]): Decision =>
    async (tx) =>
      applyBrokerOrder(tx, (await lockOrder(tx, made.id))!, {
        ref: made.providerRef!,
        status,
        reason: null,
        fills: fillIds.map((fillId) => ({
          fillId,
          quantity: made.quantity / 4n,
          price: made.limitPrice! * times,
          executedAt: now,
        })),
      })
  return { code, record: `order:${made.id}`, hear }
}

/** It takes in a fill, or it is cancelled and gives the whole lock back. */
async function order(): Promise<Pair> {
  const { code, hear } = await brokerOrder()
  return {
    code,
    lost: hear('partially_filled', 'one'),
    other: hear('cancelled'),
  }
}

/** With the issuer: it is confirmed, or it fails and is given back. */
async function conversion(): Promise<Pair> {
  const { code, made } = await customerWith((customerId) =>
    submitTestConversion(t, { now, customerId, stuck: false })
  )
  const hear =
    (status: IssuerStatus): Decision =>
    (tx) => {
      issuerProvider.override({
        ...createMockIssuer(),
        status: async (ref) => ({ ref, status, reason: null }),
      })
      return pollConversion(tx, { aggregateId: made.id } as OutboxEvent)
    }
  return { code, lost: hear('confirmed'), other: hear('failed') }
}

/** Runs a decision that lands, and whose transaction is lost after that. */
async function loseCommit(decide: Decision) {
  const lost = new Error('the commit was lost')
  const run = withTx(t.db, async (tx) => {
    await decide(tx)
    throw lost
  })
  await expect(run).rejects.toBe(lost)
}

/**
 * Runs a decision whose transaction is lost with its chain on the way.
 * What it returns lets the chain arrive, and says what the first leg that
 * was not only broken by another was answered.
 */
async function loseOnTheWay(decide: Decision) {
  const lost = new Error('the connection was lost')
  let answers: ReturnType<Client['createTransfers']>
  vi.spyOn(tigerBeetle, 'createTransfers').mockImplementationOnce(
    async (batch) => {
      const { requests } = slow
      slow.hold()
      answers = client.createTransfers(batch)
      await vi.waitFor(() => expect(slow.requests).toBe(requests + 1))
      throw lost
    }
  )
  await expect(withTx(t.db, decide)).rejects.toBe(lost)
  return async () => {
    slow.release()
    const statuses = (await answers).map(
      ({ status }) => CreateTransferStatus[status]
    )
    return statuses.find((status) => status !== 'linked_event_failed')
  }
}

describe.skipIf(!tigerBeetleInfo)('two decisions about one record', () => {
  beforeAll(async () => {
    slow = await startProxy(tigerBeetleInfo!.addresses)
    t = await createTigerBeetleDb()
    setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => now })
  })
  beforeEach(async () => {
    client = await openClient(slow.address)
    await client.lookupAccounts([1n])
  })
  afterEach(() => {
    slow.release()
    client.destroy()
    vi.restoreAllMocks()
    issuerProvider.override(undefined)
  })
  afterAll(async () => {
    setRouteRuntime(undefined)
    closeLedger()
    await slow?.close()
    await t?.close()
  })

  describe.each([
    ['a withdrawal is settled, then given back', withdrawal],
    ['a withdrawal is given back, then settled', reversed(withdrawal)],
    ['an order takes in a fill, then gives all back', order],
    ['an order gives all back, then takes in a fill', reversed(order)],
    ['a conversion is confirmed, then fails', conversion],
    ['a conversion fails, then is confirmed', reversed(conversion)],
    // The second of these moves nothing, and rules out the first all the same
    ['a deposit is taken by the bank, then fails', deposit],
    ['a send is rejected, then approved', send],
    ['a parked payout is failed, then sent again', parkedPayout],
    ['a late return is taken back, then stands', lateReturn],
  ])('%s', (_, make) => {
    it('does not let the first, which is lost, land after the second', async () => {
      const { code, lost, other } = await make()
      const arrive = await loseOnTheWay(lost)
      await withTx(t.db, other)
      const decided = await snapshot(code)

      expect(await arrive()).toMatch(/^exists/)
      expect(await snapshot(code)).toEqual(decided)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })

    it('does not let the second land once the first is in', async () => {
      const { code, lost, other } = await make()
      const arrive = await loseOnTheWay(lost)
      // The second has read all it reads by now
      let decided: unknown
      onNextChain(async () => {
        expect(await arrive()).toBe('created')
        decided = await snapshot(code)
      })
      await expect(withTx(t.db, other)).rejects.toThrow(LedgerAheadError)
      expect(await snapshot(code)).toEqual(decided)

      // It passes once the first is decided again
      await withTx(t.db, lost)
      expect(await snapshot(code)).toEqual(decided)
      expect(await health(t.db)).toMatchObject({ ok: true })
    })
  })

  it('lets nothing land after a run that found all it wanted there', async () => {
    const { code, lost: settle, other: giveBack } = await withdrawal()
    await loseCommit(settle)
    // This one finds it settled, undoes that, and is lost as well
    const arrive = await loseOnTheWay(giveBack)
    await withTx(t.db, settle)
    const settled = await snapshot(code)

    expect(await arrive()).toMatch(/^exists/)
    expect(await snapshot(code)).toEqual(settled)
    expect(await health(t.db)).toMatchObject({ ok: true })
  })

  it('takes over what several lost runs left, each of which knew more', async () => {
    const { code, record, hear } = await brokerOrder()
    await loseCommit(hear('partially_filled', 'one'))
    await loseCommit(hear('partially_filled', 'one', 'two'))
    // It finds all of it there, and leaves a guard alone
    await loseCommit(hear('partially_filled', 'one', 'two'))
    await loseCommit(hear('partially_filled', 'one', 'two', 'three'))
    await withTx(t.db, hear('filled', 'one', 'two', 'three', 'four'))

    expect((await snapshot(code))['NOVA|available']).toBe(1_000_000n)
    expect(await health(t.db)).toMatchObject({ ok: true })
    // The lock, a turn of each lost run, and its own
    const turns = eq(ledgerTurns.record, record)
    expect(await t.db.select().from(ledgerTurns).where(turns)).toEqual([
      { record, turn: 6 },
    ])
  })

  it('posts nothing for fills that cost more than the order set aside', async () => {
    const { code, hear } = await brokerOrder(5n)
    const before = await snapshot(code)

    // The lock of the customer's other order would have paid the rest
    for (const status of ['partially_filled', 'cancelled'] as const) {
      await expect(withTx(t.db, hear(status, 'one'))).rejects.toThrow(
        /spent more than it set aside/
      )
    }
    expect(await snapshot(code)).toEqual(before)
    expect(await health(t.db)).toMatchObject({ ok: true })
  })

  it('does not let a lock land after another amount was locked for the record', async () => {
    const { id: customerId } = await createTestCustomer(t)
    await fundTestCustomer(t, customerId, 900n)
    const orderId = crypto.randomUUID()
    const lock =
      (amount: bigint): Decision =>
      (tx) =>
        postNew(
          tx,
          { type: 'order', id: orderId },
          buyLocked({ orderId, customerId, amount })
        )
    const arrive = await loseOnTheWay(lock(400n))
    await withTx(t.db, lock(401n))
    expect(await arrive()).toMatch(/^exists/)
    expect(await snapshot(customerAccountCode(customerId))).toEqual({
      'USD|available': 499n,
      'USD|locked': 401n,
    })
  })
})
