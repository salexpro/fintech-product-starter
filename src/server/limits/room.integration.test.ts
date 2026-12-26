import { and, eq, inArray, sql } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

import {
  depositInitiated,
  depositSettled,
  mintAccepted,
  mintConfirmed,
  mintLocked,
} from '~domain/ledger/templates'
import type { LimitLevel } from '~domain/limits/levels'
import { formatDecimal } from '~domain/money/decimal'
import type { DollarAsset } from '~domain/money/dollars'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { STATES_BY_KIND, type TransferState } from '~domain/transfers/states'
import type { TransferKind } from '~domain/transfers/transfer'
import { lockCustomerMoney } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import { isIdempotencyKeyViolation } from '~server/db/errors'
import {
  customerLevels,
  customers,
  transfers,
  withdrawalDestinations,
} from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { setRouteRuntime } from '~server/http/runtime'
import { customerBalances, health } from '~server/ledger'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import {
  failTransfer,
  lockTransfer,
  moveTransfer,
  returnTransfer,
  settleTransfer,
  type Transfer,
} from '~server/transfers/moves'
import {
  buyTestShares,
  createTestCustomer,
  fundTestAcusd,
  fundTestCustomer,
} from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  customersBelowZero,
  onPostgres,
  postJournals as post,
} from '~test/setup/test-ledger'
import { dice } from '~test/support/flow-simulation'
import { doneOrWaitingOnLock } from '~test/support/lock-wait'

import { limitsOf } from './room'

// How much may move, on a real Postgres: what the sums come to, the edge of
// each window, a deposit the bank takes back, and requests that arrive at
// the same moment. The rules themselves are tested without a database in
// src/domain/limits/room.test.ts.

const HOUR = 3_600_000
const DAY = 24 * HOUR

let t: TestDb
let clock = new Date('2026-03-02T10:00:00.000Z')
let holdDays = 5

beforeAll(async () => {
  t = await createTestDb({ poolMax: 30 })
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    get depositHoldDays() {
      return holdDays
    },
    now: () => clock,
  })
})
beforeEach(() => {
  clock = new Date('2026-03-02T10:00:00.000Z')
  holdDays = 5
})
afterEach(async () => {
  expect((await health(t.db)).ok).toBe(true)
  expect(await customersBelowZero(t)).toEqual([])
})
afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

const system = { type: 'system' } as const
const later = (ms: number, from = clock) => new Date(from.getTime() + ms)

/** A customer whose checks passed so long ago, with older money. */
async function customer(
  options: { verified?: number; cents?: bigint; acusdCents?: bigint } = {}
): Promise<string> {
  const { verified = 100 * DAY, cents = 0n, acusdCents = 0n } = options
  const { id } = await createTestCustomer(t)
  await t.db
    .update(customers)
    .set({ verifiedAt: later(-verified) })
    .where(eq(customers.id, id))
  if (cents > 0n) await fundTestCustomer(t, id, cents)
  if (acusdCents > 0n) await fundTestAcusd(t, id, acusdCents)
  return id
}

const putOn = (customerId: string, level: LimitLevel) =>
  t.db.insert(customerLevels).values({
    customerId,
    level,
    note: 'FUNDS_CONFIRMED',
    setBy: 'test',
    setAt: clock,
  })

/** An address the customer may send to. */
async function addressOf(customerId: string): Promise<string> {
  const [row] = await t.db
    .insert(withdrawalDestinations)
    .values({
      customerId,
      kind: 'chain_address',
      address: `0x${crypto.randomUUID().replaceAll('-', '')}00000000`,
      label: 'A wallet',
      usableAfter: later(-DAY),
      heldBy: 'self_hosted',
      recipient: 'self',
    })
    .returning({ id: withdrawalDestinations.id })
  return row.id
}

const deposit = async (customerId: string, amount: bigint) =>
  (
    await withTx(t.db, (tx) =>
      createDeposit(tx, {
        customerId,
        amount,
        fundingSourceId: 'fs_demo_checking',
        actor: system,
        now: clock,
      })
    )
  ).transfer

const withdraw = async (customerId: string, amount: bigint) =>
  (
    await withTx(t.db, (tx) =>
      createWithdrawal(tx, {
        customerId,
        amount,
        fundingSourceId: 'fs_demo_checking',
        actor: system,
        now: clock,
      })
    )
  ).transfer

const send = async (
  customerId: string,
  amount: bigint,
  destinationId: string
) =>
  (
    await withTx(t.db, (tx) =>
      createWithdrawal(tx, {
        customerId,
        amount,
        destinationId,
        actor: system,
        now: clock,
      })
    )
  ).transfer

/** Moves a transfer on, behind its lock, as every flow does. */
const move = (
  { id }: Pick<Transfer, 'id'>,
  how: (
    tx: Parameters<typeof lockTransfer>[0],
    transfer: Transfer
  ) => Promise<Transfer>
) => withTx(t.db, async (tx) => how(tx, (await lockTransfer(tx, id))!))

/** The bank takes a deposit, and the money arrives. */
const arrive = async (asked: Transfer) => {
  await move(asked, (tx, one) =>
    moveTransfer(tx, one, {
      to: 'submitted',
      journals: [
        depositInitiated({
          transferId: one.id,
          customerId: one.customerId,
          amount: one.amount,
        }),
      ],
    })
  )
  return move(asked, (tx, one) => settleTransfer(tx, one, clock))
}

/** The bank takes a deposit back after it arrived. */
const takeBack = (settled: Transfer) =>
  move(settled, (tx, one) =>
    returnTransfer(tx, one, {
      reason: TRANSFER_REASONS.returned_by_bank,
      now: clock,
    })
  )

/** Hands a payout over and says how it ended. */
async function pay(
  asked: Transfer,
  end: 'settled' | 'returned' | 'failed' = 'settled'
) {
  await move(asked, (tx, one) => moveTransfer(tx, one, { to: 'submitting' }))
  await move(asked, (tx, one) => moveTransfer(tx, one, { to: 'submitted' }))
  return move(asked, (tx, one) =>
    end === 'settled'
      ? settleTransfer(tx, one, clock)
      : end === 'returned'
        ? returnTransfer(tx, one, {
            reason: TRANSFER_REASONS.returned_by_bank,
            now: clock,
          })
        : failTransfer(tx, one, {
            to: 'failed',
            reason: TRANSFER_REASONS.provider_failed,
            now: clock,
          })
  )
}

const limits = (customerId: string) =>
  limitsOf(t.db, { customerId, now: clock })

/** What may leave in dollars now, as the customer is told. */
const roomOf = async (customerId: string) =>
  (await limits(customerId)).withdrawal.room.USD

async function refusal(attempt: Promise<unknown>) {
  try {
    await attempt
  } catch (error) {
    if (!(error instanceof ApiProblem)) throw error
    return { code: error.code, detail: error.message, room: error.room }
  }
  throw new Error('It was let through')
}

const availableOf = async (customerId: string) => {
  const balances = await customerBalances(t.db, customerId)
  return balances.find(({ asset }) => asset.code === 'USD')?.available ?? 0n
}

/** What left or is about to, by the rows. */
const askedFor = async (customerId: string, kind: TransferKind) =>
  (
    await t.db
      .select()
      .from(transfers)
      .where(
        and(eq(transfers.customerId, customerId), eq(transfers.kind, kind))
      )
  ).reduce(
    (sum, { asset, amount }) =>
      sum + (asset === 'USD' ? amount * 10_000n : amount),
    0n
  )

describe('the sums, over random transfers', () => {
  // By hand and on purpose with nothing of src/domain/limits: a loop over
  // every transfer there ever was, in millionths of a dollar
  interface Row {
    kind: TransferKind
    asset: DollarAsset
    amount: bigint
    state: TransferState
    parkedFrom: TransferState | null
    createdAt: Date
    settledAt: Date | null
    /** The ledger has it as arrived, and the row does not say so yet. */
    ahead: boolean
  }
  interface Case {
    rows: Row[]
    verifiedAt: Date
    level: LimitLevel | null
    available: Record<DollarAsset, bigint>
  }

  const M = 1_000_000n
  const TABLE = {
    new: { withdrawal: [2_000n, 10_000n], deposit: [5_000n, 20_000n] },
    standard: { withdrawal: [10_000n, 50_000n], deposit: [25_000n, 100_000n] },
    raised: { withdrawal: [50_000n, 250_000n], deposit: [100_000n, 500_000n] },
  } as const
  const micro = ({ asset, amount }: { asset: DollarAsset; amount: bigint }) =>
    asset === 'USD' ? amount * 10_000n : amount
  const least = (...sums: bigint[]) => sums.reduce((a, b) => (b < a ? b : a))

  const levelByHand = ({ level, verifiedAt }: Case, at: Date) =>
    level ??
    (at.getTime() - verifiedAt.getTime() < 30 * DAY ? 'new' : 'standard')

  function usedByHand(
    { rows }: Case,
    kind: TransferKind,
    ms: number,
    at: Date
  ) {
    let sum = 0n
    for (const row of rows) {
      if (row.kind !== kind) continue
      if (['failed', 'rejected', 'returned'].includes(row.state)) continue
      if (at.getTime() - row.createdAt.getTime() < ms) sum += micro(row)
    }
    return sum
  }

  function heldByHand({ rows }: Case, at: Date) {
    if (holdDays === 0) return 0n
    let sum = 0n
    for (const row of rows) {
      if (row.kind !== 'deposit') continue
      const owed = row.parkedFrom === 'settled'
      const young =
        row.state === 'settled' &&
        at.getTime() - row.settledAt!.getTime() < holdDays * DAY
      if (owed || young || row.ahead) sum += micro(row)
    }
    return sum
  }

  function roomByHand(one: Case, what: DollarAsset | 'deposit', at: Date) {
    const kind = what === 'deposit' ? 'deposit' : 'withdrawal'
    const [day, month] = TABLE[levelByHand(one, at)][kind]
    const bounds = [
      day * M - usedByHand(one, kind, DAY, at),
      month * M - usedByHand(one, kind, 30 * DAY, at),
    ]
    if (what !== 'deposit') {
      const usd = one.available.USD * 10_000n
      bounds.push(what === 'USD' ? usd : one.available.ACUSD)
      bounds.push(usd + one.available.ACUSD - heldByHand(one, at))
    }
    const sum = least(...bounds)
    const room = sum > 0n ? sum : 0n
    return what === 'ACUSD' ? room : room / 10_000n
  }

  /** The first moment at which there is more, tried at every edge. */
  function nextByHand(one: Case, what: DollarAsset | 'deposit') {
    const now = roomByHand(one, what, clock)
    const edges = [
      one.verifiedAt.getTime() + 30 * DAY,
      ...one.rows.flatMap(({ createdAt, settledAt }) => [
        createdAt.getTime() + DAY,
        createdAt.getTime() + 30 * DAY,
        (settledAt?.getTime() ?? 0) + holdDays * DAY,
      ]),
    ]
    for (const edge of edges.sort((a, b) => a - b)) {
      if (edge <= clock.getTime()) continue
      const more = roomByHand(one, what, new Date(edge)) - now
      if (more > 0n) return { at: new Date(edge), more }
    }
    return null
  }

  /** A history somebody could have, with many transfers at an edge. */
  async function draw(customerId: string, seed: number): Promise<Case> {
    const next = dice(seed)
    const upTo = (n: number) => Math.floor(next() * n)
    const pick = <T>(from: readonly T[]): T => from[upTo(from.length)]
    const aboutNow = () => pick([-1, 0, 1])
    const destinationId = await addressOf(customerId)

    const level = pick([null, null, 'new', 'standard', 'raised'] as const)
    const verifiedAt = later(-pick([30 * DAY + aboutNow(), upTo(60 * DAY)]))
    if (level) await putOn(customerId, level)
    await t.db
      .update(customers)
      .set({ verifiedAt })
      .where(eq(customers.id, customerId))
    // Small sums beside large ones, so that now one rule stops it and now
    // another
    const largest = pick([300_00, 2_000_00, 6_000_00])
    const available = {
      USD: BigInt(1 + upTo(largest * pick([1, 10]))),
      ACUSD: BigInt(1 + upTo(largest * pick([1, 10]))) * 10_000n,
    }
    await fundTestCustomer(t, customerId, available.USD)
    await fundTestAcusd(t, customerId, available.ACUSD / 10_000n)

    const rows = Array.from({ length: 40 }, (): Row => {
      const kind = pick(['deposit', 'withdrawal'] as const)
      const asset =
        kind === 'withdrawal' ? pick(['USD', 'ACUSD'] as const) : 'USD'
      const createdAt = later(
        -pick([
          DAY + aboutNow(),
          30 * DAY + aboutNow(),
          upTo(DAY),
          upTo(30 * DAY),
          upTo(45 * DAY),
          // The clock of the server that wrote it was ahead
          -upTo(2_000),
        ])
      )
      const state = pick(STATES_BY_KIND[kind])
      const parkedFrom =
        state !== 'parked'
          ? null
          : pick(
              kind === 'deposit'
                ? (['created', 'submitted', 'pending', 'settled'] as const)
                : (['created', 'submitting', 'submitted'] as const)
            )
      const hasSettled = state === 'settled' || parkedFrom === 'settled'
      const settledAt = hasSettled
        ? later(-pick([holdDays * DAY + aboutNow(), upTo(12 * DAY)]))
        : null
      const onItsWay = ['submitted', 'pending'].includes(parkedFrom ?? state)
      return {
        kind,
        asset,
        amount:
          asset === 'USD'
            ? BigInt(1 + upTo(largest))
            : BigInt(1 + upTo(largest * 10_000)),
        state,
        parkedFrom,
        createdAt,
        settledAt,
        ahead: kind === 'deposit' && onItsWay && next() < 0.3,
      }
    })
    await t.db.insert(transfers).values(
      rows.map((row) => ({
        customerId,
        rail: row.asset === 'USD' ? ('bank' as const) : ('chain' as const),
        fundingSourceId: row.asset === 'USD' ? 'fs_demo_checking' : null,
        destinationId: row.asset === 'USD' ? null : destinationId,
        parkedAt: row.parkedFrom ? clock : null,
        kind: row.kind,
        asset: row.asset,
        amount: row.amount,
        state: row.state,
        parkedFrom: row.parkedFrom,
        createdAt: row.createdAt,
        settledAt: row.settledAt,
      }))
    )
    // The ledger has what is on its way as pending, and as available where
    // it is ahead of the row
    for (const row of rows) {
      if (row.kind !== 'deposit') continue
      if (!['submitted', 'pending'].includes(row.parkedFrom ?? row.state)) {
        continue
      }
      const money = {
        transferId: crypto.randomUUID(),
        customerId,
        amount: row.amount,
      }
      await withTx(t.db, (tx) =>
        post(
          tx,
          depositInitiated(money),
          ...(row.ahead ? [depositSettled(money)] : [])
        )
      )
      if (row.ahead) available.USD += row.amount
    }
    return { rows, verifiedAt, level, available }
  }

  it.each([5, 1, 0])(
    'are what a person adds up, with a hold of %i days',
    async (days) => {
      holdDays = days
      const stops = new Set<string>()
      for (let seed = 1; seed <= 25; seed += 1) {
        const where = `hold ${days}, seed ${seed}`
        const { id } = await createTestCustomer(t)
        const one = await draw(id, seed * 1_000 + days)
        const answer = await limits(id)

        const cents = (sum: bigint) =>
          formatDecimal((sum + 9_999n) / 10_000n, 2)
        const level = levelByHand(one, clock)
        expect(answer.level, where).toBe(level)
        for (const kind of ['withdrawal', 'deposit'] as const) {
          const [day, month] = TABLE[level][kind]
          expect(answer[kind], where).toMatchObject({
            day: {
              limit: `${day}.00`,
              used: cents(usedByHand(one, kind, DAY, clock)),
            },
            month: {
              limit: `${month}.00`,
              used: cents(usedByHand(one, kind, 30 * DAY, clock)),
            },
          })
        }
        expect(answer.held.amount, where).toBe(cents(heldByHand(one, clock)))

        for (const [what, room] of [
          ['USD', answer.withdrawal.room.USD],
          ['ACUSD', answer.withdrawal.room.ACUSD],
          ['deposit', answer.deposit.room.USD],
        ] as const) {
          const scale = what === 'ACUSD' ? 6 : 2
          const next = nextByHand(one, what)
          expect(room, `${where}, ${what}`).toMatchObject({
            now: formatDecimal(roomByHand(one, what, clock), scale),
            next: next && {
              at: next.at.toISOString(),
              more: formatDecimal(next.more, scale),
            },
          })
          stops.add(room.stop)
        }
      }
      // The draws reach every rule, or this proves less than it says
      expect([...stops].sort()).toEqual(
        [
          'BALANCE',
          ...(days > 0 ? ['DEPOSIT_NOT_CLEARED'] : []),
          'LIMIT_24_HOURS',
          'LIMIT_30_DAYS',
        ].sort()
      )
    }
  )
})

describe('the edge of each window, to the millisecond', () => {
  it('24 hours', async () => {
    const jordan = await customer({ cents: 30_000_00n })
    const asked = clock
    await withdraw(jordan, 9_000_00n)

    clock = later(DAY - 1, asked)
    expect(await refusal(withdraw(jordan, 1_000_01n))).toMatchObject({
      code: 'LIMIT_REACHED',
      detail:
        'Your limit is $10,000.00 in 24 hours. You can send $1,000.00 now. $9,000.00 more from March 3, 10:00 UTC.',
      room: {
        now: '1000.00',
        stop: 'LIMIT_24_HOURS',
        next: { at: later(DAY, asked).toISOString(), more: '9000.00' },
      },
    })
    clock = later(DAY, asked)
    expect((await withdraw(jordan, 10_000_00n)).state).toBe('created')
  })

  it('30 days', async () => {
    const jordan = await customer({ cents: 80_000_00n })
    const asked = clock
    for (let day = 0; day < 5; day += 1) {
      clock = later(day * DAY, asked)
      await withdraw(jordan, 10_000_00n)
    }

    clock = later(30 * DAY - 1, asked)
    expect(await refusal(withdraw(jordan, 1_00n))).toMatchObject({
      code: 'LIMIT_REACHED',
      room: {
        now: '0.00',
        stop: 'LIMIT_30_DAYS',
        next: { at: later(30 * DAY, asked).toISOString(), more: '10000.00' },
      },
    })
    clock = later(30 * DAY, asked)
    await withdraw(jordan, 10_000_00n)
    // And the part of the second day comes back with the second day
    expect((await roomOf(jordan)).now).toBe('0.00')
  })

  it('a deposit that arrived', async () => {
    const jordan = await customer({ cents: 40_00n })
    const asked = await deposit(jordan, 100_00n)
    // Counted from when it arrived, and not from when it was asked for
    clock = later(2 * DAY)
    await arrive(asked)
    const arrived = clock

    clock = later(5 * DAY - 1, arrived)
    expect(await refusal(withdraw(jordan, 40_01n))).toMatchObject({
      code: 'DEPOSIT_NOT_CLEARED',
      detail:
        'Your bank can still take back $100.00 of what you deposited, so that much has to stay. You can send $40.00 now. $100.00 more from March 9, 10:00 UTC.',
      room: {
        now: '40.00',
        stop: 'DEPOSIT_NOT_CLEARED',
        next: { at: later(5 * DAY, arrived).toISOString(), more: '100.00' },
      },
    })
    clock = later(5 * DAY, arrived)
    expect((await withdraw(jordan, 140_00n)).state).toBe('created')
  })

  it('the day a new customer turns standard', async () => {
    const verified = clock
    const jordan = await customer({ verified: 0, cents: 30_000_00n })
    // In the middle: what was asked for as a new customer still counts
    clock = later(30 * DAY - HOUR, verified)
    await withdraw(jordan, 2_000_00n)

    clock = later(30 * DAY - 1, verified)
    expect(await refusal(withdraw(jordan, 1_00n))).toMatchObject({
      code: 'LIMIT_REACHED',
      detail:
        'Your limit is $2,000.00 in 24 hours. You can send $8,000.00 from April 1, 10:00 UTC.',
      room: {
        now: '0.00',
        next: { at: later(30 * DAY, verified).toISOString(), more: '8000.00' },
      },
    })
    expect(await limits(jordan)).toMatchObject({
      level: 'new',
      nextLevel: {
        level: 'standard',
        at: later(30 * DAY, verified).toISOString(),
      },
    })

    clock = later(30 * DAY, verified)
    expect(await limits(jordan)).toMatchObject({
      level: 'standard',
      nextLevel: null,
      withdrawal: { day: { limit: '10000.00', used: '2000.00' } },
    })
    await withdraw(jordan, 8_000_00n)
    expect((await roomOf(jordan)).now).toBe('0.00')
  })

  it('leaves a customer on the level staff set, whatever day it is', async () => {
    const jordan = await customer({ verified: 30 * DAY, cents: 5_000_00n })
    await putOn(jordan, 'new')
    expect((await refusal(withdraw(jordan, 2_000_01n))).code).toBe(
      'LIMIT_REACHED'
    )
    await withdraw(jordan, 2_000_00n)
  })
})

describe('what counts', () => {
  it('counts what still waits, and gives back what failed, was rejected or came back', async () => {
    const jordan = await customer({ cents: 30_000_00n })
    for (const end of ['failed', 'returned'] as const) {
      const one = await withdraw(jordan, 10_000_00n)
      expect((await roomOf(jordan)).now).toBe('0.00')
      await pay(one, end)
      expect((await roomOf(jordan)).now, end).toBe('10000.00')
    }
    const refused = await withdraw(jordan, 10_000_00n)
    await move(refused, (tx, one) => moveTransfer(tx, one, { to: 'held' }))
    expect((await roomOf(jordan)).now).toBe('0.00')
    await move(refused, (tx, one) =>
      failTransfer(tx, one, {
        to: 'rejected',
        reason: TRANSFER_REASONS.screening_rejected,
        now: clock,
      })
    )
    expect((await roomOf(jordan)).now).toBe('10000.00')

    // One that went out counts for as long as the window is
    await pay(await withdraw(jordan, 10_000_00n))
    expect((await roomOf(jordan)).now).toBe('0.00')
  })

  it('adds up dollars to a bank and ACUSD on chain, one for one', async () => {
    const jordan = await customer({
      cents: 20_000_00n,
      acusdCents: 20_000_00n,
    })
    const wallet = await addressOf(jordan)
    await withdraw(jordan, 9_990_00n)
    expect(await refusal(send(jordan, 10_000001n, wallet))).toMatchObject({
      code: 'LIMIT_REACHED',
      room: { now: '10.000000' },
    })
    await send(jordan, 9_999999n, wallet)
    // A millionth of a dollar is left, and no cent
    expect((await limits(jordan)).withdrawal).toMatchObject({
      day: { used: '10000.00' },
      room: { USD: { now: '0.00' }, ACUSD: { now: '0.000001' } },
    })
  })

  it('counts what comes in apart from what leaves', async () => {
    const jordan = await customer({ verified: DAY, cents: 5_000_00n })
    await deposit(jordan, 5_000_00n)
    expect(await refusal(deposit(jordan, 1_00n))).toMatchObject({
      code: 'LIMIT_REACHED',
      detail:
        'Your limit is $5,000.00 in 24 hours. You can deposit $5,000.00 from March 3, 10:00 UTC.',
    })
    await withdraw(jordan, 2_000_00n)
  })

  it('says what the customer has not got before it speaks of limits', async () => {
    const jordan = await customer({ cents: 50_00n })
    expect(await refusal(withdraw(jordan, 9_999_00n))).toMatchObject({
      code: 'INSUFFICIENT_FUNDS',
      room: undefined,
    })
  })

  it('looks at an index, also for a customer with 10,000 transfers', async () => {
    const jordan = await customer()
    // Over a year, beside others with as many between them
    const at = sql`${clock.toISOString()}::timestamptz - g * interval '50 minutes'`
    const others = await Promise.all(
      Array.from({ length: 20 }, () => customer())
    )
    for (const [who, count] of [
      [[jordan], 10_000],
      [others, 1_000],
    ] as const) {
      await t.db.execute(sql`
        insert into transfers (customer_id, kind, rail, asset, amount, state, funding_source_id, created_at, settled_at)
        select id, case when g % 2 = 0 then 'deposit' else 'withdrawal' end, 'bank', 'USD', 100, 'settled',
               'fs_demo_checking', ${at}, ${at}
          from customers, generate_series(1, ${count}) g where ${inArray(customers.id, [...who])}`)
    }
    await t.db.execute(sql`analyze transfers`)
    const seen: string[] = []
    const plan = await planOf(() => limits(jordan), seen)
    expect(seen).toHaveLength(1)
    expect(plan).toContain('transfers_customer_idx')
    expect(plan).toContain('transfers_uncleared_idx')
    expect(plan).not.toContain('Seq Scan on transfers')
  })
})

/** The plan Postgres has for the one query that reads the transfers. */
async function planOf(
  read: () => Promise<unknown>,
  seen: string[]
): Promise<string> {
  const original = t.pool.query.bind(t.pool)
  const asked: { text: string; values: unknown[] }[] = []
  t.pool.query = ((config: { text: string }, values: unknown[]) => {
    if (/from "transfers"/.test(config.text)) {
      asked.push({ text: config.text, values })
    }
    return original(config as never, values as never)
  }) as never
  try {
    await read()
  } finally {
    t.pool.query = original as never
  }
  seen.push(...asked.map(({ text }) => text))
  const { rows } = await t.pool.query<{ 'QUERY PLAN': string }>(
    `explain ${asked[0].text}`,
    asked[0].values
  )
  return rows.map((row) => row['QUERY PLAN']).join('\n')
}

describe('a deposit the bank takes back', () => {
  it('is covered, whatever its customer has asked to withdraw', async () => {
    const jordan = await customer({ cents: 100_00n })
    const arrived = await arrive(await deposit(jordan, 60_00n))
    // All that may leave is on its way out, and the bank changes its mind
    const out = await withdraw(jordan, 100_00n)
    expect((await refusal(withdraw(jordan, 1_00n))).code).toBe(
      'DEPOSIT_NOT_CLEARED'
    )
    expect((await takeBack(arrived)).state).toBe('returned')
    expect(await availableOf(jordan)).toBe(0n)
    // The payout goes on, and nobody owes anybody anything
    expect((await pay(out)).state).toBe('settled')
    expect(await availableOf(jordan)).toBe(0n)
  })

  it('stays owed when its money went into shares, for as long as a person has to decide', async () => {
    const jordan = await customer({ cents: 10_00n })
    const arrived = await arrive(await deposit(jordan, 60_00n))
    // Shares do not cover a deposit: they have no price on the day the
    // bank asks. So nothing may leave
    await buyTestShares(t, jordan, { cents: 50_00n })
    expect((await refusal(withdraw(jordan, 1_00n))).code).toBe(
      'DEPOSIT_NOT_CLEARED'
    )

    // 20 are left of the 60 the bank wants
    expect(
      await move(arrived, (tx, one) =>
        returnTransfer(tx, one, {
          reason: TRANSFER_REASONS.returned_by_bank,
          now: clock,
        })
      )
    ).toMatchObject({ state: 'parked', parkedFrom: 'settled' })
    // Time alone does not make it theirs
    clock = later(40 * DAY)
    expect(await refusal(withdraw(jordan, 1_00n))).toMatchObject({
      code: 'DEPOSIT_NOT_CLEARED',
      room: { now: '0.00', next: null },
    })
    await fundTestCustomer(t, jordan, 45_00n)
    expect((await roomOf(jordan)).now).toBe('5.00')
  })

  it('is still on the platform when it was converted, and none of it leaves', async () => {
    const jordan = await customer({ cents: 10_00n })
    const wallet = await addressOf(jordan)
    const arrived = await arrive(await deposit(jordan, 60_00n))
    const mint = {
      conversionId: crypto.randomUUID(),
      customerId: jordan,
      usdAmount: 60_00n,
    }
    await withTx(t.db, (tx) =>
      post(tx, mintLocked(mint), ...mintAccepted(mint), mintConfirmed(mint))
    )
    // 10 dollars and 60 ACUSD, less the 60 that came from the bank
    expect((await limits(jordan)).withdrawal.room).toMatchObject({
      USD: { now: '10.00', stop: 'BALANCE' },
      ACUSD: { now: '10.000000', stop: 'DEPOSIT_NOT_CLEARED' },
    })
    // The ledger takes a return from the dollars, so a person has to look
    expect((await takeBack(arrived)).state).toBe('parked')
    clock = later(40 * DAY)
    expect((await refusal(send(jordan, 10_000001n, wallet))).code).toBe(
      'DEPOSIT_NOT_CLEARED'
    )
    await send(jordan, 10_000000n, wallet)
    expect((await roomOf(jordan)).now).toBe('0.00')
  })

  it('does not move while a withdrawal is asked for, which reads the deposits and then the balance', async () => {
    const jordan = await customer({ cents: 100_00n })
    const arrived = await arrive(await deposit(jordan, 60_00n))
    const next = await deposit(jordan, 40_00n)
    for (const change of [() => takeBack(arrived), () => arrive(next)]) {
      let done = false
      let other: Promise<void> | undefined
      await withTx(t.db, async (tx) => {
        await lockCustomerMoney(tx, jordan)
        const read = () => limitsOf(tx, { customerId: jordan, now: clock })
        const before = await read()
        other = change().then(() => {
          done = true
        })
        await doneOrWaitingOnLock(t, () => done)
        expect(await read()).toEqual(before)
      })
      await other
    }
    expect(await availableOf(jordan)).toBe(140_00n)
  })

  it('and a withdrawal at the same moment: never the same money twice', async () => {
    let returnedFirst = 0
    for (let round = 0; round < 25; round += 1) {
      const jordan = await customer({ cents: 100_00n })
      const arrived = await arrive(await deposit(jordan, 60_00n))
      const [back, out] = await Promise.allSettled([
        takeBack(arrived),
        withdraw(jordan, 100_00n),
      ])
      // Either order leaves enough for both
      expect(back).toMatchObject({ value: { state: 'returned' } })
      expect(out.status).toBe('fulfilled')
      expect(await availableOf(jordan)).toBe(0n)

      // And one that is asked for with the deposit in it is refused in both
      const sam = await customer({ cents: 100_00n })
      const other = await arrive(await deposit(sam, 60_00n))
      const [, both] = await Promise.allSettled([
        takeBack(other),
        withdraw(sam, 100_01n).catch((error: ApiProblem) => error.code),
      ])
      const code = both.status === 'fulfilled' ? both.value : both.reason
      expect(['DEPOSIT_NOT_CLEARED', 'INSUFFICIENT_FUNDS']).toContain(code)
      if (code === 'INSUFFICIENT_FUNDS') returnedFirst += 1
      expect(await availableOf(sam)).toBe(100_00n)
    }
    expect(returnedFirst).toBeLessThan(25)
  })
})

describe('a request that comes again under its key', () => {
  class Lost extends Error {}

  /** All of 100 dollars, under this key. `lost` ends it before its commit. */
  const ask = (customerId: string, key: string, lost = false) =>
    withTx(t.db, async (tx) => {
      const { transfer } = await createWithdrawal(tx, {
        customerId,
        amount: 100_00n,
        fundingSourceId: 'fs_demo_checking',
        actor: system,
        now: clock,
        idempotencyKey: key,
      })
      if (lost) throw new Lost()
      return transfer
    })

  it('is told that its key was used, and not that its own first run took the room', async () => {
    const jordan = await customer({ cents: 100_00n })
    const key = crypto.randomUUID()
    await ask(jordan, key)
    const error = await ask(jordan, key).catch((thrown: unknown) => thrown)
    expect(isIdempotencyKeyViolation(error)).toBe(true)
    expect(await askedFor(jordan, 'withdrawal')).toBe(100_000000n)
  })

  it('goes through when the first run was lost after its lock was in the ledger', async () => {
    const jordan = await customer({ cents: 100_00n })
    const key = crypto.randomUUID()
    await expect(ask(jordan, key, true)).rejects.toThrow(Lost)
    // Postgres undid the lock with the rest. TigerBeetle keeps it
    expect(await availableOf(jordan)).toBe(onPostgres ? 100_00n : 0n)

    // Somebody else's request does not get that money
    if (!onPostgres) {
      expect((await refusal(withdraw(jordan, 1_00n))).code).toBe(
        'INSUFFICIENT_FUNDS'
      )
    }
    expect((await ask(jordan, key)).state).toBe('created')
    expect(await availableOf(jordan)).toBe(0n)
    expect((await limits(jordan)).withdrawal.day.used).toBe('100.00')
  })

  it('still has to fit under the limits when its lock is there', async () => {
    const jordan = await customer({ cents: 10_050_00n })
    const key = crypto.randomUUID()
    await expect(ask(jordan, key, true)).rejects.toThrow(Lost)
    await withdraw(jordan, 9_950_00n)
    expect((await refusal(ask(jordan, key))).code).toBe('LIMIT_REACHED')
    // The money is still its own once there is room
    clock = later(DAY)
    expect((await ask(jordan, key)).state).toBe('created')
    expect(await availableOf(jordan)).toBe(0n)
  })
})

describe('at the same moment', () => {
  const twenty = Array.from({ length: 20 }, (_, index) => index)

  /** How many were let through, and why the rest were not. */
  async function outcomes(attempts: Promise<Transfer>[]) {
    const settled = await Promise.allSettled(attempts)
    const codes = settled.flatMap((one) => {
      if (one.status === 'fulfilled') return []
      if (one.reason instanceof ApiProblem) return [one.reason.code]
      throw one.reason
    })
    return { through: settled.length - codes.length, codes: new Set(codes) }
  }

  it('lets three withdrawals of twenty through, with room for three', async () => {
    const jordan = await customer({ cents: 90_000_00n })
    expect(
      await outcomes(twenty.map(() => withdraw(jordan, 3_000_00n)))
    ).toEqual({ through: 3, codes: new Set(['LIMIT_REACHED']) })
    expect(await askedFor(jordan, 'withdrawal')).toBe(9_000_000000n)
    expect(await availableOf(jordan)).toBe(81_000_00n)
  })

  it('counts those to a bank and those on chain together', async () => {
    const jordan = await customer({
      cents: 60_000_00n,
      acusdCents: 60_000_00n,
    })
    const wallet = await addressOf(jordan)
    const { through } = await outcomes(
      twenty.map((index) =>
        index % 2 === 0
          ? withdraw(jordan, 3_000_00n)
          : send(jordan, 3_000_000000n, wallet)
      )
    )
    expect(through).toBe(3)
    expect(await askedFor(jordan, 'withdrawal')).toBe(9_000_000000n)
  })

  it('keeps a deposit the bank can take back, where the ledger alone would let it go', async () => {
    const jordan = await customer({ cents: 300_00n })
    await arrive(await deposit(jordan, 100_00n))
    expect(await outcomes(twenty.map(() => withdraw(jordan, 100_00n)))).toEqual(
      { through: 3, codes: new Set(['DEPOSIT_NOT_CLEARED']) }
    )
    expect(await availableOf(jordan)).toBe(100_00n)
  })

  it('lets three deposits of twenty through, with room for three', async () => {
    const jordan = await customer()
    expect(
      await outcomes(twenty.map(() => deposit(jordan, 8_000_00n)))
    ).toEqual({ through: 3, codes: new Set(['LIMIT_REACHED']) })
    expect(await askedFor(jordan, 'deposit')).toBe(24_000_000000n)
  })

  it('does not hold up another customer, or what only names this one', async () => {
    const [jordan, sam] = [
      await customer({ cents: 10_00n }),
      await customer({ cents: 10_00n }),
    ]
    await withTx(t.db, async (tx) => {
      await createWithdrawal(tx, {
        customerId: jordan,
        amount: 1_00n,
        fundingSourceId: 'fs_demo_checking',
        actor: system,
        now: clock,
      })
      // While the first is open, and so is whatever only names the customer
      await withdraw(sam, 1_00n)
      await addressOf(jordan)
    })
  })
})
