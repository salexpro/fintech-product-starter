import 'server-only'

import { and, asc, count, eq, isNotNull, min, ne, sql } from 'drizzle-orm'

import { PERSONAS, personaByKey } from '~domain/demo/personas'
import { permissionsFor } from '~domain/authz/permissions'
import { formatDecimal } from '~domain/money/decimal'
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

import { WORLD_CUSTOMERS } from './cast'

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

/** The states the world leaves each customer in, by user id. */
export const EXPECTED_STATES: Readonly<Record<string, PersonStates>> = {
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
  persona_dana_ortiz: {
    ...NONE,
    transfers: ['deposit:settled'],
    businessApplications: ['approved'],
  },
  world_noor_haddad: { ...NONE, applications: ['in_review'] },
  world_tomas_varga: {
    ...NONE,
    transfers: ['deposit:settled', 'withdrawal:held'],
    holds: ['open'],
  },
  world_priya_nair: {
    ...NONE,
    transfers: ['deposit:parked', 'withdrawal:settled'],
  },
  world_kofi_mensah: {
    ...NONE,
    transfers: ['deposit:settled', 'withdrawal:parked'],
    conversions: ['mint:confirmed'],
  },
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
  world_mara_lind: {
    ...NONE,
    transfers: ['deposit:settled', 'withdrawal:exchanging'],
    conversions: ['mint:confirmed'],
  },
}

/** How much work waits in each ops queue, as the console's home counts it. */
export const EXPECTED_QUEUES = {
  identityReviews: 1,
  businessReviews: 1,
  holds: 1,
  travelRuleReviews: 1,
  approvals: 1,
  parkedTransfers: 3,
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

const sorted = (values: string[]) => [...values].sort()

/** One customer's records, as their states. */
async function statesOf(
  db: Executor,
  customerId: string
): Promise<PersonStates> {
  const ofTransfers = await db
    .select({ kind: transfers.kind, state: transfers.state })
    .from(transfers)
    .where(eq(transfers.customerId, customerId))
  const ofOrders = await db
    .select({ symbol: orders.symbol, state: orders.state })
    .from(orders)
    .where(eq(orders.customerId, customerId))
  const ofConversions = await db
    .select({ direction: conversions.direction, state: conversions.state })
    .from(conversions)
    .where(eq(conversions.customerId, customerId))
  const ofApplications = await db
    .select({ state: kycApplications.state })
    .from(kycApplications)
    .where(eq(kycApplications.customerId, customerId))
  const ofBusinesses = await db
    .select({ state: kybApplications.state })
    .from(kybApplications)
    .where(eq(kybApplications.customerId, customerId))
  const ofHolds = await db
    .select({ state: screeningHolds.state })
    .from(screeningHolds)
    .where(eq(screeningHolds.customerId, customerId))
  return {
    transfers: sorted(ofTransfers.map((row) => `${row.kind}:${row.state}`)),
    orders: sorted(ofOrders.map((row) => `${row.symbol}:${row.state}`)),
    conversions: sorted(
      ofConversions.map((row) => `${row.direction}:${row.state}`)
    ),
    applications: sorted(ofApplications.map((row) => row.state)),
    businessApplications: sorted(ofBusinesses.map((row) => row.state)),
    holds: sorted(ofHolds.map((row) => row.state)),
  }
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
  const snapshot: WorldSnapshot = { customers: {}, outbox: {} }
  for (const row of rows) {
    snapshot.customers[row.userId] = {
      ...(await statesOf(db, row.id)),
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

/**
 * What reconciliation should show and does not: the two breaks, every
 * cent explained on every day, and the first day clean. A long mock
 * delay can put the evening of the build on a statement already. Priya
 * Nair's late return is then a break too, and a true one: the bank took
 * the money back and the ledger could not.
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

  return [
    planned.join() !== EXPECTED_BREAKS.join() &&
      `The breaks are ${JSON.stringify(planned)}, not ${JSON.stringify(EXPECTED_BREAKS)}.`,
    days[0]?.status !== 'clean' && 'The first day is not clean.',
    days.some((day) => Number(day.proof.unexplained) !== 0) &&
      'A day has a difference nothing explains.',
    problem && `The import of statements needs a person: ${problem}.`,
  ].filter((line) => typeof line === 'string')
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
 * records are in their planned states, the outbox holds nothing
 * unfinished but the one dead event, each ops queue has its work, and
 * the bank and the ledger differ by the two planned breaks alone.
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

  problems.push(...(await reconciliationProblems(db, input.now)))
  problems.push(...(await alertProblems(db)))

  if (problems.length > 0) {
    throw new Error(
      `The demo world did not come out as planned. ${problems.join(' ')}`
    )
  }
}
