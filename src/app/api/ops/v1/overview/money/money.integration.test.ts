import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { Permission } from '~domain/authz/permissions'
import { ROLES, type Role } from '~domain/authz/roles'
import { MONEY_DAYS } from '~domain/ops/money-days'
import type { TransferKind } from '~domain/transfers/transfer'
import type { TransferState } from '~domain/transfers/states'
import type { Problem } from '~lib/api/problem'
import { setRoles } from '~server/authz/roles'
import { customerOfUser } from '~server/customers/customers'
import { withTx } from '~server/db/client'
import {
  reconBreaks,
  screeningHolds,
  transfers,
  withdrawalDestinations,
} from '~server/db/schema'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import { opsMoney, type OpsMoney } from '~server/ops/money'
import { openTestBreak } from '~test/setup/test-break'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

import { GET as listReconBreaks } from '../../reconciliation/breaks/route'
import { GET as getOpsMoney } from './route'

// The figures of money on the console's home, against records written
// straight to the tables and added up by hand here. Half of them belong to
// a member of staff who is a customer too, and no figure may have any of
// theirs for that person.

const ORIGIN = 'http://localhost:3000'
const clock = new Date('2026-03-02T09:00:00.000Z')
const at = (text: string) => new Date(`2026-${text}:00.000Z`)

let t: TestDb
let memory: MemoryAuth

async function person(roles: Role[] = []) {
  const user = memory.addUser()
  if (roles.length > 0) {
    await withTx(t.db, (tx) =>
      setRoles(tx, { userId: user.id, roles, grantedBy: 'test' })
    )
  }
  return { userId: user.id, headers: memory.signIn(user.id).headers }
}
type Caller = Awaited<ReturnType<typeof person>>

function call(caller: Caller) {
  const headers = new Headers(caller.headers)
  headers.set('origin', ORIGIN)
  return getOpsMoney(
    new Request(`${ORIGIN}/api/ops/v1/overview/money`, { headers }),
    { params: Promise.resolve({}) } satisfies RouteContext
  )
}

async function moneyOf(caller: Caller): Promise<OpsMoney> {
  const response = await call(caller)
  expect(response.status).toBe(200)
  return (await response.json()) as OpsMoney
}

interface Movement {
  kind: TransferKind
  /** Minor units. Dollars by bank, or ACUSD on chain for a send. */
  amount: bigint
  asset?: 'USD' | 'ACUSD'
  state?: TransferState
  settledAt?: Date
  /** When it came back. */
  completedAt?: Date
}

async function move(customerId: string, movement: Movement) {
  const { asset = 'USD', state = 'settled', settledAt, completedAt } = movement
  const [destination] =
    asset === 'ACUSD'
      ? await t.db
          .insert(withdrawalDestinations)
          .values({
            customerId,
            kind: 'chain_address',
            label: 'Wallet',
            address: `0x${crypto.randomUUID().replace(/-/g, '')}00000000`,
            usableAfter: at('01-01T00:00'),
          })
          .returning()
      : []
  await t.db.insert(transfers).values({
    customerId,
    kind: movement.kind,
    rail: asset === 'USD' ? 'bank' : 'chain',
    asset,
    amount: movement.amount,
    state,
    fundingSourceId: asset === 'USD' ? 'fs_test' : null,
    destinationId: destination?.id ?? null,
    settledAt: settledAt ?? null,
    completedAt: completedAt ?? settledAt ?? null,
  })
}

/** A hold on this many cents, opened and maybe decided at these times. */
async function hold(
  customerId: string,
  cents: bigint,
  createdAt: Date,
  decidedAt?: Date
) {
  await t.db.insert(screeningHolds).values({
    subjectType: 'transfer',
    subjectId: crypto.randomUUID(),
    customerId,
    reason: 'SCREENING_AMOUNT_LIMIT',
    direction: 'out',
    asset: 'USD',
    amount: cents,
    createdAt,
    ...(decidedAt && { state: 'released', decidedBy: 'someone', decidedAt }),
  })
}

/** A difference with the bank of this many cents, ended at this time. */
async function difference(
  input: { cents: bigint; direction?: 'in' | 'out'; transferId?: string },
  openedAt: Date,
  endedAt?: Date
) {
  const row = await openTestBreak(t, { ...input, openedAt })
  if (endedAt) {
    await t.db
      .update(reconBreaks)
      .set({ state: 'cleared', endedAt })
      .where(eq(reconBreaks.id, row.id))
  }
}

let riley: Caller
let staffCustomer: Caller

beforeAll(async () => {
  t = await createTestDb()
  memory = createMemoryAuth()
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: memory.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
  riley = await person(['ops_reviewer'])
  staffCustomer = await person(['customer', 'ops_admin'])
  const own = (await customerOfUser(t.db, staffCustomer.userId))!
  const payer = await createTestCustomer(t)

  // Today until nine: 100.00 in, 12.35 out in ACUSD, and 5.00 that a bank
  // took back three days after it had arrived
  await move(payer.id, {
    kind: 'deposit',
    amount: 100_00n,
    settledAt: at('03-02T00:00'),
  })
  await move(payer.id, {
    kind: 'withdrawal',
    asset: 'ACUSD',
    amount: 12_345_678n,
    settledAt: at('03-02T08:59'),
  })
  await move(payer.id, {
    kind: 'deposit',
    amount: 5_00n,
    state: 'returned',
    settledAt: at('02-27T12:00'),
    completedAt: at('03-02T01:00'),
  })
  // Yesterday: 40.00 before nine and 7.00 after it
  await move(payer.id, {
    kind: 'deposit',
    amount: 40_00n,
    settledAt: at('03-01T09:00'),
  })
  await move(payer.id, {
    kind: 'deposit',
    amount: 7_00n,
    settledAt: at('03-01T09:01'),
  })
  // The first minute of the first day, and the last one before it
  await move(payer.id, {
    kind: 'withdrawal',
    amount: 9_00n,
    settledAt: at('02-03T00:00'),
  })
  await move(payer.id, {
    kind: 'withdrawal',
    amount: 1_000_00n,
    settledAt: at('02-02T23:59'),
  })
  // None of these moved: under way, refused, and sent back before it arrived
  await move(payer.id, { kind: 'deposit', amount: 500_00n, state: 'pending' })
  await move(payer.id, {
    kind: 'withdrawal',
    amount: 500_00n,
    state: 'failed',
    completedAt: at('03-02T02:00'),
  })
  await move(payer.id, {
    kind: 'deposit',
    amount: 500_00n,
    state: 'returned',
    completedAt: at('03-02T02:00'),
  })
  // The member of staff's own, on the same days
  await move(own.id, {
    kind: 'deposit',
    amount: 1_00n,
    settledAt: at('03-02T03:00'),
  })
  await move(own.id, {
    kind: 'withdrawal',
    amount: 2_00n,
    settledAt: at('03-01T03:00'),
  })

  // Held now: 300.00 since the day before yesterday, and 50.00 since an
  // hour ago. Yesterday at nine 80.00 more was, which is decided since.
  await hold(payer.id, 300_00n, at('02-28T10:00'))
  await hold(payer.id, 50_00n, at('03-02T08:00'))
  await hold(payer.id, 80_00n, at('02-28T10:00'), at('03-02T07:00'))
  await hold(payer.id, 999_00n, at('02-20T10:00'), at('02-21T10:00'))
  await hold(own.id, 3_00n, at('02-28T10:00'))

  // Differences: 75.00 above and 1.00 below are 76.00 and not 74.00. One of
  // 20.00 was open yesterday at nine and has cleared.
  await difference({ cents: 75_00n }, at('02-28T10:00'))
  await difference({ cents: 1_00n, direction: 'out' }, at('03-02T01:00'))
  await difference({ cents: 20_00n }, at('02-28T10:00'), at('03-01T20:00'))
  const [ownTransfer] = await t.db
    .select({ id: transfers.id })
    .from(transfers)
    .where(eq(transfers.customerId, own.id))
  await difference(
    { cents: 4_00n, transferId: ownTransfer.id },
    at('02-28T10:00')
  )
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

describe('GET /api/ops/v1/overview/money: what each figure says', () => {
  it('leaves out what is about the caller, in every figure and on every day', async () => {
    const own = await moneyOf(staffCustomer)
    expect(own.settled).toMatchObject({
      today: { in: '100.00', out: '17.35' },
      yesterday: { in: '40.00', out: '0.00' },
    })
    expect(own.held).toEqual({ now: '350.00', yesterday: '380.00' })
    expect(own.difference).toEqual({
      now: '76.00',
      yesterday: '95.00',
      breaks: 2,
    })

    // Everyone else sees theirs as well
    const others = await moneyOf(riley)
    expect(others.settled).toMatchObject({
      today: { in: '101.00', out: '17.35' },
      yesterday: { in: '40.00', out: '2.00' },
    })
    expect(others.held).toEqual({ now: '353.00', yesterday: '383.00' })
    expect(others.difference).toEqual({
      now: '80.00',
      yesterday: '99.00',
      breaks: 3,
    })
  })

  it('says of the open breaks what the page of breaks says of them', async () => {
    const totalOf = async (caller: Caller, search = '') => {
      const headers = new Headers(caller.headers)
      headers.set('origin', ORIGIN)
      const response = await listReconBreaks(
        new Request(`${ORIGIN}/api/ops/v1/reconciliation/breaks${search}`, {
          headers,
        }),
        { params: Promise.resolve({}) } satisfies RouteContext
      )
      expect(response.status).toBe(200)
      return ((await response.json()) as { open: object }).open
    }
    // 75.00 above and 1.00 below: by size, and with their signs
    const own = { breaks: 2, amount: '76.00', net: '74.00' }
    expect(await totalOf(staffCustomer)).toEqual(own)
    // Of all of them, whatever the list is narrowed to
    expect(await totalOf(staffCustomer, '?limit=1')).toEqual(own)
    expect(await totalOf(staffCustomer, '?state=cleared')).toEqual(own)
    expect(await totalOf(riley)).toEqual({
      breaks: 3,
      amount: '80.00',
      net: '78.00',
    })
  })

  it('has every day once, the oldest first, and nothing from before', async () => {
    const { days } = (await moneyOf(staffCustomer)).settled!
    expect(days).toHaveLength(MONEY_DAYS)
    expect(
      days.filter((day) => day.in !== '0.00' || day.out !== '0.00')
    ).toEqual([
      { day: '2026-02-03', in: '0.00', out: '9.00' },
      // It had arrived then, whatever became of it later
      { day: '2026-02-27', in: '5.00', out: '0.00' },
      { day: '2026-03-01', in: '47.00', out: '0.00' },
      { day: '2026-03-02', in: '100.00', out: '17.35' },
    ])
    expect(days[0].day).toBe('2026-02-03')
  })

  it('says the same of today above the chart and in it', async () => {
    const { today, days } = (await moneyOf(riley)).settled!
    expect(days.at(-1)).toEqual({ day: '2026-03-02', ...today })
  })
})

describe('GET /api/ops/v1/overview/money: who sees which figure', () => {
  it.each<[Role | 'no role', number]>([
    ...ROLES.map((role): [Role, number] => [
      role,
      role === 'customer' ? 403 : 200,
    ]),
    ['no role', 403],
  ])('answers %s with %i', async (role, status) => {
    const response = await call(await person(role === 'no role' ? [] : [role]))
    expect(response.status).toBe(status)
    const body = (await response.json()) as OpsMoney | Problem
    if (status === 403) {
      expect((body as Problem).code).toBe('FORBIDDEN')
      return
    }
    expect(Object.keys(body).sort()).toEqual(['difference', 'held', 'settled'])
  })

  it.each<[Permission, (keyof OpsMoney)[]]>([
    ['ops:transfers:read', ['settled']],
    ['ops:holds:read', ['held']],
    ['ops:recon:read', ['difference']],
    ['ops:ledger:read', []],
  ])('reads with %s only what it opens', async (permission, expected) => {
    const money = await opsMoney(t.db, {
      viewerId: 'someone',
      permissions: ['ops:console:access', permission],
      now: clock,
    })
    expect(Object.keys(money)).toEqual(expected)
  })
})
