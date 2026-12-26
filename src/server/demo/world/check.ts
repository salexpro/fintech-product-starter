import 'server-only'

import { and, asc, count, eq, isNotNull, min, ne, sql } from 'drizzle-orm'

import { FREEZABLE_PERSONA_ID } from '~domain/demo/person-fixed'
import { PERSONAS, personaByKey } from '~domain/demo/personas'
import { permissionsFor } from '~domain/authz/permissions'
import { canonicalJson } from '~domain/idempotency/hash'
import { formatDecimal } from '~domain/money/decimal'
import { DAY_MS } from '~domain/reconciliation/statement'
import type { Executor } from '~server/db/client'
import {
  alertMessages,
  alerts,
  conversions,
  customers,
  externalStatements,
  integrationEvents,
  kybApplications,
  kycApplications,
  ledgerEntries,
  ledgerJournals,
  orderFills,
  orders,
  outboxEvents,
  reconBreaks,
  webhookAttempts,
  webhookDeliveries,
  screeningHolds,
  transfers,
} from '~server/db/schema'
import { health } from '~server/ledger/health'
import { customerBalances } from '~server/ledger/balances'
import { opsOverview, type OpsOverview } from '~server/ops/overview'
import { dayFacts } from '~server/reconciliation/ops-read'
import { importStatus } from '~server/reconciliation/source'

import { WORLD_CUSTOMERS, worldCustomer, type WorldCustomerKey } from './cast'
import { PAST, PAST_PEOPLE, type PastAct } from './past'

/**
 * What the demo world holds when it is built as planned, and the check
 * that it does. The build runs the check last, inside its transaction,
 * so a world that came out differently is never committed. The tests
 * read the same snapshot to compare two builds.
 */

/** One person's records, each as `what:state`, sorted. */
export interface PersonStates {
  transfers: string[]
  orders: string[]
  conversions: string[]
  applications: string[]
  businessApplications: string[]
  holds: string[]
}

const NONE: PersonStates = {
  transfers: [],
  orders: [],
  conversions: [],
  applications: [],
  businessApplications: [],
  holds: [],
}

/** The states the last days leave each customer in, by user id. */
const LAST_DAYS: Readonly<Record<string, PersonStates>> = {
  persona_jordan_lee: {
    ...NONE,
    transfers: [
      'deposit:returned',
      'deposit:settled',
      'deposit:settled',
      'withdrawal:parked',
      'withdrawal:settled',
    ],
    orders: ['ACME:filled', 'NOVA:submitted', 'ORBT:filled'],
    conversions: ['mint:confirmed'],
  },
  persona_sam_patel: NONE,
  persona_dana_ortiz: { ...NONE, businessApplications: ['approved'] },
  persona_casey_wells: {
    ...NONE,
    transfers: ['withdrawal:parked', 'withdrawal:settled'],
  },
  world_noor_haddad: { ...NONE, applications: ['in_review'] },
  world_tomas_varga: {
    ...NONE,
    transfers: ['withdrawal:held'],
    holds: ['open'],
  },
  world_priya_nair: {
    ...NONE,
    transfers: ['deposit:parked', 'withdrawal:settled'],
  },
  world_kofi_mensah: { ...NONE, transfers: ['withdrawal:parked'] },
  world_elena_ruiz: {
    ...NONE,
    transfers: ['deposit:settled', 'deposit:settled'],
    orders: ['NOVA:submitted'],
    conversions: ['mint:submitted'],
  },
  world_ines_moreau: {
    ...NONE,
    transfers: ['deposit:settled', 'withdrawal:created'],
  },
  world_mila_brandt: { ...NONE, businessApplications: ['in_review'] },
  world_mara_lind: { ...NONE, transfers: ['withdrawal:exchanging'] },
}

/** What each customer did in the past (past.ts), by user id. */
const PAST_BY_USER = new Map(
  PAST_PEOPLE.map((who) => {
    const { id } = personaByKey(who) ?? worldCustomer(who as WorldCustomerKey)
    return [id, PAST[who].map(([, , act]) => act)]
  })
)

/** What an act of the past left, and how it ended. */
const PAST_FIELD = {
  deposit: 'transfers',
  withdraw: 'transfers',
  send: 'transfers',
  order: 'orders',
  mint: 'conversions',
  burn: 'conversions',
} as const satisfies Record<PastAct['do'], keyof PersonStates>

function endOf(act: PastAct): string {
  switch (act.do) {
    case 'deposit':
      return `deposit:${act.ends}`
    case 'withdraw':
    case 'send':
      return 'withdrawal:settled'
    case 'order':
      return `${act.symbol}:${act.ends}`
    default:
      return `${act.do}:confirmed`
  }
}

/**
 * The states the world leaves each customer in, by user id: the last
 * days, and what the story of the past (past.ts) says happened before.
 */
export const EXPECTED_STATES: Readonly<Record<string, PersonStates>> =
  Object.fromEntries(
    Object.entries(LAST_DAYS).map(([userId, last]) => {
      const states = structuredClone(last)
      for (const act of PAST_BY_USER.get(userId) ?? []) {
        states[PAST_FIELD[act.do]].push(endOf(act))
      }
      for (const field of Object.values(states)) field.sort()
      return [userId, states]
    })
  )

/**
 * What the people of the past hold in the end, of what no price decides:
 * the ACUSD and the shares they can use. Their dollars follow the market.
 */
export const EXPECTED_HOLDINGS: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  // Eighty tours of 25.00, and the shares of the past next to the new ones
  persona_jordan_lee: {
    ACUSD: '2000.000000',
    ACME: '6.000000',
    ORBT: '13.000000',
    NOVA: '9.000000',
  },
  world_elena_ruiz: {
    ACUSD: '250.000000',
    ORBT: '6.000000',
    NOVA: '4.000000',
  },
  world_ines_moreau: { ACME: '2.000000' },
  // The second send is parked, with its ACUSD set aside
  persona_casey_wells: { ACUSD: '70.000000', ACME: '2.000000' },
  // What the two sends of the last days left
  world_kofi_mensah: { ACUSD: '179.830000' },
  world_mara_lind: { ACUSD: '115.000000' },
}

/** How much work waits in each ops queue, as the console's home counts it. */
export const EXPECTED_QUEUES = {
  identityReviews: 1,
  businessReviews: 1,
  holds: 1,
  travelRuleReviews: 1,
  approvals: 1,
  parkedTransfers: 4,
  otherStuckTransfers: 1,
  deadEvents: 1,
  stuckOrders: 1,
  stuckConversions: 1,
} as const

/** The breaks the world starts with, and whose money they are about. */
export const EXPECTED_BREAKS = [
  'amount_differs of world_elena_ruiz',
  'unknown_at_bank of nobody',
]

/** The queues as the home shows them to someone who may read them all. */
export function queuesOf(overview: OpsOverview) {
  return {
    identityReviews: overview.identityReviews?.waiting,
    businessReviews: overview.businessReviews?.waiting,
    holds: overview.holds?.open,
    travelRuleReviews: overview.travelRuleReviews?.waiting,
    approvals: overview.approvals?.waiting,
    parkedTransfers: overview.transfers?.parked,
    otherStuckTransfers: overview.transfers?.otherStuck,
    deadEvents: overview.outbox?.dead,
    stuckOrders: overview.orders?.stuck,
    stuckConversions: overview.conversions?.stuck,
  }
}

/**
 * Every customer's records, as their states, by the customer's id. One
 * read for each table: a build runs this on its way out, and each round
 * trip counts.
 */
async function statesByCustomer(
  db: Executor
): Promise<(customerId: string) => PersonStates> {
  const found = new Map<string, PersonStates>()
  const statesOf = (customerId: string) => {
    const states = found.get(customerId) ?? structuredClone(NONE)
    found.set(customerId, states)
    return states
  }
  for (const row of await db.select().from(transfers)) {
    statesOf(row.customerId).transfers.push(`${row.kind}:${row.state}`)
  }
  for (const row of await db.select().from(orders)) {
    statesOf(row.customerId).orders.push(`${row.symbol}:${row.state}`)
  }
  for (const row of await db.select().from(conversions)) {
    statesOf(row.customerId).conversions.push(`${row.direction}:${row.state}`)
  }
  for (const row of await db.select().from(kycApplications)) {
    statesOf(row.customerId).applications.push(row.state)
  }
  for (const row of await db.select().from(kybApplications)) {
    statesOf(row.customerId).businessApplications.push(row.state)
  }
  for (const row of await db.select().from(screeningHolds)) {
    statesOf(row.customerId).holds.push(row.state)
  }
  for (const states of found.values()) {
    for (const field of Object.values(states)) field.sort()
  }
  return statesOf
}

/** One customer's balances, as decimal strings by asset. */
async function balancesOf(db: Executor, customerId: string) {
  const held = await customerBalances(db, customerId)
  return Object.fromEntries(
    held.map((balance) => {
      const { scale } = balance.asset
      return [
        balance.asset.code,
        {
          available: formatDecimal(balance.available, scale),
          pending: formatDecimal(balance.pending, scale),
          locked: formatDecimal(balance.locked, scale),
        },
      ]
    })
  )
}

/** What the world is, without the ids of its records. */
export interface WorldSnapshot {
  /** Each customer by user id: their records' states and their balances. */
  customers: Record<
    string,
    PersonStates & {
      balances: Record<
        string,
        { available: string; pending: string; locked: string }
      >
    }
  >
  /** Outbox events by status. */
  outbox: Record<string, number>
}

/** Reads the world as it stands in `db`. */
export async function worldSnapshot(db: Executor): Promise<WorldSnapshot> {
  const rows = await db
    .select({ id: customers.id, userId: customers.userId })
    .from(customers)
    .orderBy(asc(customers.userId))
  const statesOf = await statesByCustomer(db)
  const snapshot: WorldSnapshot = { customers: {}, outbox: {} }
  for (const row of rows) {
    snapshot.customers[row.userId] = {
      ...statesOf(row.id),
      balances: await balancesOf(db, row.id),
    }
  }
  const events = await db
    .select({ status: outboxEvents.status, n: count() })
    .from(outboxEvents)
    .groupBy(outboxEvents.status)
  for (const { status, n } of events) snapshot.outbox[status] = n
  return snapshot
}

/** Every user id the world has a customer for: the personas who are customers, and the cast. */
export const WORLD_CUSTOMER_USER_IDS = [
  ...PERSONAS.filter((persona) => persona.roles.includes('customer')).map(
    (persona) => persona.id
  ),
  ...WORLD_CUSTOMERS.map((customer) => customer.id),
].sort()

/** The past reaches back this far, for a chart of three months. */
const PAST_REACHES_DAYS = 90

/**
 * What the past should be and is not: as long as planned, over and done
 * with, and dated as it happened. The oldest record of the last days that
 * waits for somebody is less than five days old.
 */
async function pastProblems(db: Executor, now: Date): Promise<string[]> {
  const daysAgo = (days: number) =>
    sql`${new Date(now.getTime() - days * DAY_MS).toISOString()}::timestamptz`
  const { rows } = await db.execute<{ what: string; n: number }>(sql`
    with record as (
      select id::text as id, created_at, completed_at is null or next_attempt_at is not null as waits
        from ${transfers}
      union all
      select id::text, created_at, state not in ('filled', 'cancelled', 'expired') or next_attempt_at is not null
        from ${orders}
      union all
      select id::text, created_at, state <> 'confirmed' or next_attempt_at is not null
        from ${conversions}
    ), journal as (
      select j.id, j.posted_at, coalesce(r.created_at, o.created_at) as made_at
        from ${ledgerJournals} j
        left join record r on r.id = j.reference
        left join ${orderFills} f on f.id::text = j.reference
        left join record o on o.id = f.order_id::text
    )
    select 'records that are ninety days old' as what, count(*)::int as n
      from record where created_at < ${daysAgo(PAST_REACHES_DAYS)}
    union all
    select 'old records that wait', count(*)::int
      from record where waits and created_at < ${daysAgo(5)}
    union all
    select 'journals dated otherwise than their record', count(*)::int
      from journal where made_at is null or posted_at < made_at
        or posted_at > made_at + interval '2 days'
    union all
    select 'entries dated otherwise than their journal', count(*)::int
      from ${ledgerEntries} e join journal j on j.id = e.journal_id
     where e.created_at <> j.posted_at`)
  return rows
    .filter(({ what, n }) => (what.includes('ninety') ? n === 0 : n > 0))
    .map(({ what, n }) => `There are ${n} ${what}.`)
}

/**
 * What reconciliation should show and does not: a statement for every day
 * since the past began, ninety of them clean before the day of the two
 * breaks, and every cent explained on every day. A long mock delay can put
 * the evening of the build on a statement already. Priya Nair's late
 * return is then a break too, and a true one: the bank took the money back
 * and the ledger could not.
 */
async function reconciliationProblems(
  db: Executor,
  now: Date
): Promise<string[]> {
  const open = await db
    .select({ type: reconBreaks.type, userId: customers.userId })
    .from(reconBreaks)
    .leftJoin(customers, eq(customers.id, reconBreaks.customerId))
  const planned = open
    .filter((row) => row.userId !== 'world_priya_nair')
    .map((row) => `${row.type} of ${row.userId ?? 'nobody'}`)
    .sort()
  const statements = await db
    .select()
    .from(externalStatements)
    .orderBy(asc(externalStatements.sequence))
  const days = (
    await dayFacts(db, statements, { viewerId: 'nobody', now })
  ).map((day) => day.summary)
  const { problem } = await importStatus(db, now)
  const firstOpen = days.findIndex((day) => day.status !== 'clean')

  return [
    planned.join() !== EXPECTED_BREAKS.join() &&
      `The breaks are ${JSON.stringify(planned)}, not ${JSON.stringify(EXPECTED_BREAKS)}.`,
    (firstOpen < PAST_REACHES_DAYS || days[firstOpen]?.openBreaks !== 2) &&
      `The bank and the ledger agree on ${firstOpen} days before the breaks.`,
    days.some((day) => Number(day.proof.unexplained) !== 0) &&
      'A day has a difference nothing explains.',
    problem && `The import of statements needs a person: ${problem}.`,
  ].filter((line) => typeof line === 'string')
}

/** The accounts that are not open: the one a visitor finds frozen. */
async function accountProblems(db: Executor): Promise<string[]> {
  const found = await db
    .select({ userId: customers.userId, status: customers.status })
    .from(customers)
    .where(ne(customers.status, 'active'))
  const [one, ...others] = found
  return others.length === 0 &&
    one?.userId === FREEZABLE_PERSONA_ID &&
    one.status === 'restricted'
    ? []
    : [`The accounts that are not open are ${JSON.stringify(found)}.`]
}

/** The one alert there is: the stop Morgan forgot, which Riley took. */
async function alertProblems(db: Executor): Promise<string[]> {
  const found = await db
    .select({
      check: alerts.check,
      closedAt: alerts.closedAt,
      takenBy: alerts.takenBy,
      said: db.$count(
        alertMessages,
        and(
          eq(alertMessages.alertId, alerts.id),
          isNotNull(alertMessages.sentAt)
        )
      ),
    })
    .from(alerts)
  const [one, ...others] = found
  const isPlanned =
    others.length === 0 &&
    one?.check === 'work_stopped' &&
    one.closedAt !== null &&
    one.takenBy === personaByKey('riley')!.id &&
    one.said === 2
  return isPlanned ? [] : [`The alerts are ${JSON.stringify(found)}.`]
}

/**
 * Checks that the world came out as planned, and throws with every
 * difference when it did not: the ledger balances, every customer's
 * records are in their planned states, one account is frozen, nothing of
 * the past waits for anybody, the outbox holds nothing unfinished but the
 * one dead event, each ops queue has its work, and the bank and the ledger
 * differ by the two planned breaks alone.
 */
export async function checkWorld(
  db: Executor,
  input: { now: Date }
): Promise<void> {
  const problems: string[] = []

  const ledger = await health(db)
  if (!ledger.ok) problems.push('The ledger does not balance.')

  const snapshot = await worldSnapshot(db)
  const userIds = Object.keys(snapshot.customers).sort()
  if (userIds.join() !== WORLD_CUSTOMER_USER_IDS.join()) {
    problems.push(`The customers are ${userIds.join(', ')}.`)
  }
  for (const [userId, expected] of Object.entries(EXPECTED_STATES)) {
    const found = snapshot.customers[userId]
    if (!found) continue
    for (const field of Object.keys(expected) as (keyof PersonStates)[]) {
      if (found[field].join() !== expected[field].join()) {
        problems.push(
          `${userId} has ${field} ${JSON.stringify(found[field])}, not ${JSON.stringify(expected[field])}.`
        )
      }
    }
  }
  for (const [userId, holdings] of Object.entries(EXPECTED_HOLDINGS)) {
    const found = Object.fromEntries(
      Object.entries(snapshot.customers[userId]?.balances ?? {})
        .filter(([asset]) => asset !== 'USD')
        .map(([asset, { available }]) => [asset, available])
    )
    if (canonicalJson(found) !== canonicalJson(holdings)) {
      problems.push(
        `${userId} holds ${JSON.stringify(found)}, not ${JSON.stringify(holdings)}.`
      )
    }
  }

  const unfinished = await db
    .select({ status: outboxEvents.status, type: outboxEvents.type })
    .from(outboxEvents)
    .where(ne(outboxEvents.status, 'done'))
  if (
    unfinished.length !== 1 ||
    unfinished[0].status !== 'dead' ||
    unfinished[0].type !== 'transfer.created'
  ) {
    problems.push(
      `The outbox holds ${JSON.stringify(unfinished)} unfinished, not one dead transfer.created.`
    )
  }

  // The endpoint has its deliveries, all through, and the returned
  // deposit's took a second try (src/server/demo/webhook-sink.ts)
  const deliveries = await db
    .select({ state: webhookDeliveries.state, tries: webhookDeliveries.tries })
    .from(webhookDeliveries)
  if (
    deliveries.length < 3 ||
    deliveries.some((delivery) => delivery.state !== 'delivered') ||
    !deliveries.some((delivery) => delivery.tries === 2)
  ) {
    problems.push(
      `The webhook deliveries are ${JSON.stringify(deliveries)}, not all delivered with one on its second try.`
    )
  }

  // An event's time is when its transfer ended, on the world's clock,
  // so it is never after the first try that told it
  const late = await db
    .select({ id: integrationEvents.id })
    .from(integrationEvents)
    .innerJoin(
      webhookDeliveries,
      eq(webhookDeliveries.eventId, integrationEvents.id)
    )
    .innerJoin(
      webhookAttempts,
      eq(webhookAttempts.deliveryId, webhookDeliveries.id)
    )
    .groupBy(integrationEvents.id)
    .having(sql`${integrationEvents.occurredAt} > ${min(webhookAttempts.at)}`)
  if (late.length > 0) {
    problems.push(
      `${late.length} webhook event(s) are dated after their first try.`
    )
  }

  const morgan = personaByKey('morgan')!
  const queues = queuesOf(
    await opsOverview(db, {
      viewerId: morgan.id,
      permissions: permissionsFor(morgan.roles),
      now: input.now,
    })
  )
  if (JSON.stringify(queues) !== JSON.stringify(EXPECTED_QUEUES)) {
    problems.push(
      `The ops queues hold ${JSON.stringify(queues)}, not ${JSON.stringify(EXPECTED_QUEUES)}.`
    )
  }

  problems.push(...(await pastProblems(db, input.now)))
  problems.push(...(await reconciliationProblems(db, input.now)))
  problems.push(...(await accountProblems(db)))
  problems.push(...(await alertProblems(db)))

  if (problems.length > 0) {
    throw new Error(
      `The demo world did not come out as planned. ${problems.join(' ')}`
    )
  }
}
