import { and, asc, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'
import { DAY_MS } from '~domain/reconciliation/statement'
import { provisionUser } from '~server/auth/better-auth/provision'
import { requestConversion } from '~server/conversions/create'
import type { Customer } from '~server/customers/customers'
import { withTx, type Tx } from '~server/db/client'
import {
  externalStatements,
  reconBreaks,
  reconMatches,
  withdrawalDestinations,
} from '~server/db/schema'
import { seedPersonaAddresses, seedPersonas } from '~server/db/seed'
import { requestOrderCancel } from '~server/orders/cancel'
import { placeOrder } from '~server/orders/place'
import { dayFacts } from '~server/reconciliation/ops-read'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import type { Destination } from '~server/transfers/destinations'
import { createTestAuth } from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { schemaTables } from '../reset'
import { CHECKING, customerOf, SAVINGS } from './acts'
import { fillingLimit, neverFillingLimit } from './cast'
import { inWorld, runWork, type World } from './drive'
import {
  PAST_PEOPLE,
  type DatedAct,
  type PastAct,
  type PastPerson,
} from './past'
import { runsOf, writeActs, writeStatements } from './written'

// The past of the world is written and not played (written.ts). Here one
// of each act is played as well, through the flows' own functions and
// background work, and both have to leave the same rows in every table.

// As a reset plays it. Elsewhere a deposit cannot leave for some days, and
// here one of each act comes two days after the last
vi.mock('~server/demo/mode', () => ({ demoMode: () => true }))

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})
afterAll(() => t.close())

const SHARE = 1_000_000n

/** One of each, two days apart, each with what the ones before it left. */
const ACTS: PastAct[] = [
  { do: 'deposit', amount: 2_400_50n, account: CHECKING, ends: 'settled' },
  { do: 'deposit', amount: 250_13n, account: SAVINGS, ends: 'returned' },
  { do: 'withdraw', amount: 120_40n, account: SAVINGS },
  {
    do: 'order',
    side: 'buy',
    symbol: 'ACME',
    quantity: 3n * SHARE,
    ends: 'filled',
  },
  {
    do: 'order',
    side: 'sell',
    symbol: 'ACME',
    quantity: SHARE,
    ends: 'filled',
  },
  {
    do: 'order',
    side: 'buy',
    symbol: 'ORBT',
    quantity: 4n * SHARE,
    ends: 'filled',
    limitPrice: fillingLimit('ORBT'),
  },
  {
    do: 'order',
    side: 'buy',
    symbol: 'NOVA',
    quantity: 2n * SHARE,
    ends: 'expired',
  },
  {
    do: 'order',
    side: 'buy',
    symbol: 'ORBT',
    quantity: 5n * SHARE,
    ends: 'cancelled',
  },
  { do: 'mint', usdAmount: 500_00n },
  { do: 'send', amount: 60_500000n },
  { do: 'burn', usdAmount: 100_00n },
]
const opened = new Date('2026-09-14T13:20:00.000Z')
const first = new Date('2026-09-16T14:03:11.000Z')
const story: DatedAct[] = ACTS.map((act, index) => ({
  who: 'jordan',
  at: new Date(first.getTime() + index * 2 * DAY_MS),
  act,
}))
/** The world goes on two days after the last of them. */
const until = new Date(story.at(-1)!.at.getTime() + 2 * DAY_MS)

interface Setting {
  world: World
  customer: Customer
  wallet: Destination
}

class Undo extends Error {}

/** Jordan with an account and nothing else, then `work`, and all of it undone. */
async function inNewWorld<T>(
  work: (setting: Setting) => Promise<T>
): Promise<T> {
  const { auth } = createTestAuth(t)
  let result: { value: T } | undefined
  await withTx(t.db, (tx) =>
    inWorld(tx, opened, async (world) => {
      const jordan = PERSONAS.filter(({ key }) => key === 'jordan')
      await seedPersonas(
        world.db,
        (db, input) => provisionUser(auth, db, input),
        jordan,
        opened
      )
      await seedPersonaAddresses(world.db, jordan, opened)
      const customer = await customerOf(world, jordan[0].id)
      const [wallet] = await world.tx
        .select()
        .from(withdrawalDestinations)
        .where(
          and(
            eq(withdrawalDestinations.customerId, customer.id),
            eq(withdrawalDestinations.label, 'Demo wallet')
          )
        )
      result = { value: await work({ world, customer, wallet }) }
      throw new Undo()
    })
  ).catch((error: unknown) => {
    if (!(error instanceof Undo)) throw error
  })
  return result!.value
}

/** Does it for real: the request, then background work at each of its runs. */
async function play(
  { world, customer, wallet }: Setting,
  { at, act }: DatedAct
): Promise<void> {
  const { clock, tx } = world
  clock.moveTo(at)
  const actor = { type: 'user', id: customer.userId } as const
  const asked = { customerId: customer.id, now: at, actor }
  let orderId: string | undefined
  switch (act.do) {
    case 'deposit':
      await createDeposit(tx, {
        ...asked,
        amount: act.amount,
        fundingSourceId: act.account,
      })
      break
    case 'withdraw':
      await createWithdrawal(tx, {
        ...asked,
        amount: act.amount,
        fundingSourceId: act.account,
      })
      break
    case 'send':
      await createWithdrawal(tx, {
        ...asked,
        amount: act.amount,
        destinationId: wallet.id,
      })
      break
    case 'order': {
      const { side, symbol, quantity, ends } = act
      const limitPrice =
        ends === 'filled' ? act.limitPrice : neverFillingLimit(symbol)
      ;({ id: orderId } = await placeOrder(tx, {
        ...asked,
        side,
        symbol,
        quantity,
        type: limitPrice ? 'limit' : 'market',
        limitPrice: limitPrice ?? null,
        trigger: 'api',
      }))
      break
    }
    case 'mint':
    case 'burn':
      await requestConversion(tx, {
        ...asked,
        direction: act.do,
        usdAmount: act.usdAmount,
        trigger: 'api',
      })
  }

  const { sent, done, last } = runsOf(at, act)
  clock.moveTo(sent)
  await runWork(world)
  clock.moveTo(done)
  await runWork(world)
  if (act.do === 'order' && act.ends === 'cancelled') {
    clock.moveTo(new Date(last.getTime() - 1000))
    await requestOrderCancel(tx, {
      customerId: customer.id,
      orderId: orderId!,
      now: clock.now,
      actor,
      trigger: 'api',
    })
  }
  clock.moveTo(last)
  await runWork(world)
}

const writeAll = (
  { customer, wallet, world }: Setting,
  acts: readonly DatedAct[]
) => {
  // Every act here is Jordan's
  const people = Object.fromEntries(
    PAST_PEOPLE.map((who) => [who, customer])
  ) as Record<PastPerson, Customer>
  return writeActs(world, { acts, people, wallet })
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/**
 * What differs between two builds and means nothing: counts of rows,
 * hashes that hold an id, times of this machine and of its database, and
 * when statements that came one a day were brought in and matched.
 */
const NOT_COMPARED = [
  'id',
  'position',
  'content_hash',
  'uniq_hash',
  'updated_at',
  'checked_journals_before',
  'imported_at',
  'matched_at',
  'watching_since',
]

/**
 * Every row of every table but the sign-in's, as text, with a name in
 * place of each id: which record it is, and not only that there is one.
 */
async function rowsOf(tx: Tx): Promise<Record<string, string[]>> {
  const { rows: ids } = await tx.execute<{ id: string; name: string }>(sql`
    select id::text, 'the customer' as name from customers
    union all select id::text, label from withdrawal_destinations
    union all select id::text, 'account ' || kind || ' ' || name from ledger_accounts
    union all select id::text, 'transfer of ' || created_at from transfers
    union all select id::text, 'order of ' || created_at from orders
    union all select replace(provider_ref, 'mock_ord_', ''), 'broker ref of ' || created_at from orders
    union all select id::text, 'conversion of ' || created_at from conversions
    union all select replace(provider_ref, 'mock_iss_', ''), 'issuer ref of ' || created_at from conversions
    union all select f.id::text, 'fill of ' || o.created_at
      from order_fills f join orders o on o.id = f.order_id
    union all select j.id::text, j.kind || ' of ' || coalesce(t.created_at, c.created_at, o.created_at, p.created_at)
      from ledger_journals j
      left join transfers t on t.id::text = j.reference
      left join conversions c on c.id::text = j.reference
      left join orders o on o.id::text = j.reference
      left join order_fills f on f.id::text = j.reference
      left join orders p on p.id = f.order_id
    union all select e.event_id::text, 'event ' || e.type || ' ' || e.created_at || ' ' || e.payload
      from outbox_events e
    union all select id::text, 'statement ' || sequence from external_statements
  `)
  const names = new Map(ids.map(({ id, name }) => [id, name] as const))
  // A line is named by the bank's id for it, which holds one of the above
  const { rows: lines } = await tx.execute<{ id: string; line: string }>(
    sql`select id::text, provider_line_id as line from external_statement_lines`
  )
  const named = (text: string) =>
    text
      .replace(UUID, (id) => names.get(id)?.replace(UUID, '') ?? 'some id')
      .replace(/0x[0-9a-f]{64}/g, 'a send on chain')
  for (const { id, line } of lines) names.set(id, `line ${named(line)}`)

  const tables: Record<string, string[]> = {}
  for (const table of schemaTables()) {
    if (table.startsWith('auth_')) continue
    const { rows } = await tx.execute<{ row: Record<string, unknown> }>(
      sql`select to_jsonb(t) as row from ${sql.identifier(table)} t`
    )
    tables[table] = rows
      .map(({ row }) => {
        for (const column of NOT_COMPARED) delete row[column]
        // The mock bank makes a statement when it is asked for one, and
        // what is due in the outbox goes by the database's clock
        if (row.kind === 'statements') delete row.created_at
        if (table === 'outbox_events') delete row.next_attempt_at
        return named(JSON.stringify(row))
      })
      .sort()
  }
  return tables
}

describe('the written past', () => {
  it('has row for row what the flows leave when the same is played', async () => {
    const played = await inNewWorld(async (setting) => {
      for (const act of story) await play(setting, act)
      setting.world.clock.moveTo(until)
      await runWork(setting.world)
      return rowsOf(setting.world.tx)
    })
    const written = await inNewWorld(async (setting) => {
      await writeAll(setting, story)
      await writeStatements(setting.world, until)
      setting.world.clock.moveTo(until)
      await runWork(setting.world)
      return rowsOf(setting.world.tx)
    })

    // One of each is there, so the comparison is about something
    expect(played.transfers).toHaveLength(4)
    expect(played.orders).toHaveLength(5)
    expect(played.conversions).toHaveLength(2)
    expect(played.travel_rule_records).toHaveLength(1)
    expect(played.external_statement_lines).toHaveLength(7)
    expect(played.recon_matches).toHaveLength(7)
    for (const table of Object.keys(played)) {
      expect(written[table], table).toEqual(played[table])
    }
  }, 120_000)

  it('keeps the order things happened in, in every log that is read by it', async () => {
    await inNewWorld(async (setting) => {
      await writeAll(setting, story)
      const { tx } = setting.world
      const outOfOrder = async (table: string, at: string) => {
        const { rows } = await tx.execute<{ n: number }>(sql`
          select count(*)::int as n from (
            select ${sql.identifier(at)} as at,
                   lag(${sql.identifier(at)}) over (order by id) as before
              from ${sql.identifier(table)}
          ) t where at < before`)
        return rows[0].n
      }
      expect(await outOfOrder('state_transitions', 'created_at')).toBe(0)
      expect(await outOfOrder('audit_log', 'at')).toBe(0)
      expect(await outOfOrder('outbox_events', 'created_at')).toBe(0)
      expect(await outOfOrder('ledger_entries', 'created_at')).toBe(0)
    })
  }, 60_000)

  it('agrees with the bank on every day, once the two are compared', async () => {
    await inNewWorld(async (setting) => {
      const { tx, clock } = setting.world
      await writeAll(setting, story)
      await writeStatements(setting.world, until)
      // Written, and matched by nobody yet
      expect(await tx.$count(reconMatches)).toBe(0)
      clock.moveTo(until)
      await runWork(setting.world)
      expect(await tx.$count(reconMatches)).toBeGreaterThan(0)
      expect(await tx.select().from(reconBreaks)).toEqual([])

      const statements = await tx
        .select()
        .from(externalStatements)
        .orderBy(asc(externalStatements.sequence))
      // From the day of the first act to the day before this one
      expect(statements).toHaveLength(ACTS.length * 2)
      const days = await dayFacts(tx, statements, {
        viewerId: 'nobody',
        now: until,
      })
      expect(new Set(days.map(({ summary }) => summary.status))).toEqual(
        new Set(['clean'])
      )
    })
  }, 60_000)

  it('refuses an act that would end otherwise than its story says', async () => {
    const act = (given: PastAct): DatedAct[] => [
      { who: 'jordan', at: first, act: given },
    ]
    const ends = 'settled' as const
    const refused: [PastAct, RegExp][] = [
      // The bank would send it back
      [{ do: 'deposit', amount: 40_13n, account: CHECKING, ends }, /returned/],
      // The bank would be down
      [{ do: 'deposit', amount: 40_17n, account: CHECKING, ends }, /is down/],
      // Nobody has put anything in
      [{ do: 'withdraw', amount: 40_00n, account: CHECKING }, /Not enough USD/],
      // Screening would hold it
      [{ do: 'withdraw', amount: 40_66n, account: CHECKING }, /Screening/],
    ]
    for (const [given, message] of refused) {
      await expect(
        inNewWorld((setting) => writeAll(setting, act(given))),
        JSON.stringify(given, (_, value: unknown) =>
          typeof value === 'bigint' ? String(value) : value
        )
      ).rejects.toThrow(message)
    }
  }, 60_000)
})
