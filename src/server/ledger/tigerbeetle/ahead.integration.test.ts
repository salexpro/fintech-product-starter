import { eq } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { z } from 'zod'

import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import type { Problem } from '~lib/api/problem'
import {
  approvalRequests,
  orders,
  transfers,
  travelRuleRecords,
} from '~server/db/schema'
import { defineContract } from '~server/http/contract'
import { defineRoute } from '~server/http/define-route'
import {
  brokerProvider,
  createMockBroker,
  type BrokerOrder,
} from '~server/providers/broker'
import { withTx } from '~server/db/client'
import { clearScreened } from '~server/transfers/clear'
import { createWithdrawal } from '~server/transfers/create'
import { lockTransfer, parkTransfer } from '~server/transfers/moves'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import type { TestDb } from '~test/setup/test-db'
import { placeTestOrder } from '~test/setup/test-orders'
import {
  createTigerBeetleDb,
  setTigerBeetleStore,
  tigerBeetleInfo,
} from '~test/setup/test-tigerbeetle'
import { reviewedTestSend } from '~test/setup/test-transfer'
import { createWorld, type World } from '~test/support/money-flows'
import { callRoute, signedIn, type Route } from '~test/support/route-caller'

import { POST as approveApproval } from '~app/api/ops/v1/approvals/[approvalId]/approve/route'
import { POST as declineApproval } from '~app/api/ops/v1/approvals/[approvalId]/decline/route'
import { POST as cancelOrderAtBroker } from '~app/api/ops/v1/orders/[orderId]/cancel-at-broker/route'
import { POST as resolveTransfer } from '~app/api/ops/v1/transfers/[transferId]/resolve/route'
import { POST as approveTravelRule } from '~app/api/ops/v1/travel-rule/[transferId]/approve/route'
import { POST as askTravelRuleAgain } from '~app/api/ops/v1/travel-rule/[transferId]/ask-again/route'
import { POST as rejectTravelRule } from '~app/api/ops/v1/travel-rule/[transferId]/reject/route'
import { POST as placeOrder } from '~app/api/v1/orders/route'

import { LedgerAheadError } from '../errors'
import { health } from '../health'
import { closeLedger, tigerBeetle } from './client'

// A member of staff decides, and the answer is lost once TigerBeetle has it.
// Whoever decides otherwise after that has to read why it is refused, and
// what to do. A customer reads nothing of ledgers.

setTigerBeetleStore()

type Decide = () => Promise<Response>

/** Two decisions of staff about one record, and what the first posts. */
interface Pair {
  first: Decide
  other: Decide
  moved: string
}

let t: TestDb
let world: World

/** The version of the record a person looks at now. */
async function versionOf(
  table:
    | typeof transfers
    | typeof orders
    | typeof travelRuleRecords
    | typeof approvalRequests,
  id: string
) {
  const key = 'transferId' in table ? table.transferId : table.id
  const [{ version }] = await t.db
    .select({ version: table.version })
    .from(table)
    .where(eq(key, id))
  return version
}

/** A withdrawal of 40 dollars that is parked with the bank. */
async function parkedWithdrawal(): Promise<string> {
  const { id: customerId } = await createTestCustomer(t)
  await fundTestCustomer(t, customerId, 100_00n)
  return withTx(t.db, async (tx) => {
    const { transfer } = await createWithdrawal(tx, {
      customerId,
      amount: 40_00n,
      fundingSourceId: 'fs_demo_checking',
      actor: { type: 'system' },
      now: world.now,
    })
    await clearScreened(tx, transfer, {})
    await parkTransfer(tx, (await lockTransfer(tx, transfer.id))!, {
      reason: TRANSFER_REASONS.provider_retries_exhausted,
      now: world.now,
    })
    return transfer.id
  })
}

const resolve =
  (transferId: string, to: string, who = world.staff): Decide =>
  async () =>
    callRoute(resolveTransfer, who, {
      params: { transferId },
      body: {
        to,
        note:
          to === 'submitting'
            ? 'PROVIDER_WORKING_AGAIN'
            : 'CONFIRMED_WITH_PROVIDER',
        expectedVersion: await versionOf(transfers, transferId),
      },
    })

const resolving = (other: string) => async (): Promise<Pair> => {
  const id = await parkedWithdrawal()
  return {
    first: resolve(id, 'failed'),
    other: resolve(id, other, world.colleague),
    moved: 'Withdrawal locked, undone',
  }
}

/** The same, by a colleague who approves what somebody else asked for. */
async function approving(): Promise<Pair> {
  const id = await parkedWithdrawal()
  const answer = async (route: Route, approvalId: string) =>
    callRoute(route, world.colleague, {
      params: { approvalId },
      body: { expectedVersion: await versionOf(approvalRequests, approvalId) },
    })
  /** Asks for an end, after taking back whatever was asked for before. */
  const ask = async (to: string) => {
    for (const { id: approvalId, state } of await t.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.subjectId, id))) {
      if (state === 'pending') await answer(declineApproval, approvalId)
    }
    expect((await resolve(id, to)()).status).toBe(202)
    const requests = await t.db
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.subjectId, id))
    const { id: approvalId } = requests.find(
      ({ state }) => state === 'pending'
    )!
    return answer(approveApproval, approvalId)
  }
  return {
    first: () => ask('failed'),
    other: () => ask('settled'),
    moved: 'Withdrawal locked, undone',
  }
}

/** Decides a send in review, which somebody else has rejected. */
const deciding = (route: Route, note?: string) => async (): Promise<Pair> => {
  const { id: transferId } = await reviewedTestSend(t, { now: world.now })
  // A reason after which it can be tried again as well
  await t.db
    .update(travelRuleRecords)
    .set({ reviewReason: 'NO_ANSWER' })
    .where(eq(travelRuleRecords.transferId, transferId))
  const decide = (decision: Route, why?: string) => async () =>
    callRoute(decision, world.staff, {
      params: { transferId },
      body: {
        expectedVersion: await versionOf(travelRuleRecords, transferId),
        ...(why && { note: why }),
      },
    })
  return {
    first: decide(rejectTravelRule, 'CUSTOMER_REQUEST'),
    other: decide(route, note),
    moved: 'Withdrawal locked, undone',
  }
}

/** The broker tells of a fill with the end of an order, and then of none. */
async function cancelling(): Promise<Pair> {
  const {
    id: orderId,
    quantity,
    limitPrice,
  } = await placeTestOrder(t, {
    now: world.now,
  })
  const hear = (fills: BrokerOrder['fills']) => async () => {
    brokerProvider.override({
      ...createMockBroker(),
      cancelOrder: async ({ ref }) => ({
        ref,
        status: 'cancelled',
        reason: null,
        fills,
      }),
    })
    return callRoute(cancelOrderAtBroker, world.staff, {
      params: { orderId },
      body: {
        expectedVersion: await versionOf(orders, orderId),
        note: 'BROKER_NO_FINAL_ANSWER',
      },
    })
  }
  const fill = {
    fillId: 'one',
    quantity: quantity / 4n,
    price: limitPrice!,
    executedAt: world.now,
  }
  return {
    first: hear([fill]),
    other: hear([]),
    moved: 'Trade buy filled; Trade settled; Trade buy released',
  }
}

/** Sends a request, and loses its transaction once its chain is in. */
async function lose(decide: Decide) {
  const send = tigerBeetle.createTransfers
  vi.spyOn(tigerBeetle, 'createTransfers').mockImplementationOnce(
    async (chain) => {
      await send(chain)
      throw new Error('the connection was lost')
    }
  )
  expect((await decide()).status).toBe(500)
}

const problemOf = async (response: Response) =>
  (await response.json()) as Problem

describe.skipIf(!tigerBeetleInfo)('a decision after one that was lost', () => {
  beforeAll(async () => {
    t = await createTigerBeetleDb()
    world = await createWorld(t)
  })
  afterEach(() => vi.restoreAllMocks())
  afterAll(async () => {
    world?.close()
    closeLedger()
    await t?.close()
  })

  it.each([
    ['settling a transfer that was failed', resolving('settled')],
    ['carrying on with a transfer that was failed', resolving('submitting')],
    [
      'approving a send that was rejected',
      deciding(approveTravelRule, 'DATA_SENT_ANOTHER_WAY'),
    ],
    ['trying a send again that was rejected', deciding(askTravelRuleAgain)],
    ['ending an order that ended with a fill', cancelling],
    ['approving another end than was approved', approving],
  ])('is refused with words for staff: %s', async (what, make) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    world.secondPerson(what.includes('was approved'))
    const { first, other, moved } = await make()
    await lose(first)

    const refused = await other()
    expect(refused.status).toBe(409)
    expect(await problemOf(refused)).toMatchObject({
      code: 'LEDGER_AHEAD',
      detail: `An earlier decision about this record may have gone through already. The ledger shows it (${moved}) and the record does not. This one changed nothing. Wait a minute and load the page again. If it looks the same, make that earlier decision again: no money moves twice.`,
    })

    // Which is what helps
    expect((await first()).status).toBe(200)
    expect(await health(t.db)).toMatchObject({ ok: true })
  })

  it('tells a customer who sends another order under the same key that the key is spent', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const who = await signedIn(t, world.testAuth)
    const { id } = await createTestCustomer(t, { userId: who.id })
    await fundTestCustomer(t, id, 1_000_00n)
    const key = crypto.randomUUID()
    const place = (side: 'buy' | 'sell') => () =>
      callRoute(placeOrder, who, {
        key,
        body: {
          symbol: 'NOVA',
          side,
          type: 'limit',
          quantity: '1',
          limitPrice: '100.00',
        },
      })
    await lose(place('buy'))

    const sold = await place('sell')()
    expect(sold.status).toBe(409)
    const problem = await problemOf(sold)
    expect(problem.code).toBe('IDEMPOTENCY_CONFLICT')
    expect(problem.detail).not.toMatch(/ledger/i)
    expect((await place('buy')()).status).toBe(201)
  })

  it('is an error like any other for a route that does not list it', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const contract = defineContract({
      operationId: 'testAhead',
      method: 'GET',
      path: '/api/test/ahead',
      summary: 'A read',
      tag: 'Test',
      auth: 'public',
      permission: null,
      stepUp: null,
      idempotent: false,
      resource: null,
      rateLimit: null,
      request: {},
      responses: { 200: { description: 'Read.', body: z.object({}) } },
    })
    const route = defineRoute(contract)(async () => {
      const about = { type: 'transfer', id: 'one' } as const
      throw new LedgerAheadError(about, ['withdrawal.settled'])
    })
    const answer = await callRoute(route, world.staff)
    expect(answer.status).toBe(500)
    expect(JSON.stringify(await problemOf(answer))).not.toMatch(/ledger/i)
    // The log has it
    expect(logged.mock.calls.join()).toContain('LedgerAheadError')
  })
})
