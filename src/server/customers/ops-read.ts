import 'server-only'

import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm'
import type { z } from 'zod'

import type { Permission } from '~domain/authz/permissions'
import { maskCounterpartyReference } from '~domain/compliance/holds'
import {
  CUSTOMER_AGGREGATE_TYPE,
  type CustomerStatus,
} from '~domain/customers/customer'
import { statusReasonLabel } from '~domain/customers/freeze'
import type { CustomerSearch } from '~domain/customers/search'
import {
  ACTIONS,
  INELIGIBLE_REASON_STAFF_COPY,
} from '~domain/eligibility/capabilities'
import { customerAccountCode } from '~domain/ledger/accounts'
import type { AssetCode, InstrumentSymbol } from '~domain/money/assets'
import {
  isShare,
  positionsOf,
  valueInCents,
  type Position,
} from '~domain/portfolio'
import type { TimelineDescription } from '~domain/shared/timeline'
import { peopleOf, recordApproval, requesterOf } from '~server/approvals/store'
import type { AuthAdapter, AuthUser } from '~server/auth/adapter'
import { latestBusinessApplicationOf } from '~server/business/applications'
import { holdSummaryOf } from '~server/compliance/ops'
import { listOpsConversions } from '~server/conversions/ops-read'
import type { Db, Executor, Tx } from '~server/db/client'
import { newestFirst } from '~server/db/newest-first'
import { customers, screeningHolds } from '~server/db/schema'
import { readSnapshot } from '~server/db/snapshot'
import { capabilitiesOf } from '~server/eligibility'
import type {
  opsCustomerSchema,
  opsCustomerSummarySchema,
} from '~server/http/contracts/ops-customers'
import { encodeCursor, type PageCursor } from '~server/http/cursor'
import { balances } from '~server/ledger/balances'
import { LedgerUnreachableError } from '~server/ledger/errors'
import { latestApplicationOf } from '~server/onboarding/applications'
import { auditTrail } from '~server/ops/audit-trail'
import { notOwnedBy } from '~server/ops/own-records'
import { usersById } from '~server/ops/people'
import { OrderRefusedError } from '~server/orders/errors'
import { listOpsOrders } from '~server/orders/ops-read'
import { quotesAt } from '~server/orders/quotes'
import { holdingsView, type Holding } from '~server/portfolio'
import { secondFactorActions } from '~server/recovery/ops-second-factor'
import {
  destinationView,
  listDestinations,
} from '~server/transfers/destinations'
import {
  listOpsTransfers,
  opsTransferSummaryOf,
} from '~server/transfers/ops-read'
import { timelineOf, type StateTransition } from '~server/transitions/record'
import { toTimeline } from '~server/transitions/timeline'

import type { Customer } from './customers'
import { businessesNamed, businessNamesOf } from './legal-name'
import { customerActions, type CustomerViewer } from './ops-freeze'
import { underWayOf } from './under-way'
import { CUSTOMER_VIEWED } from './viewed'

/**
 * What the ops console reads of customers: the list, the search and the
 * page of one. Nothing here changes a row. Freezing is in ops-freeze.ts.
 *
 * The customer record of the person asking is never in it (own-records.ts).
 */

export type OpsCustomerSummaryBody = z.input<typeof opsCustomerSummarySchema>
export type OpsCustomerBody = z.input<typeof opsCustomerSchema>

export const CUSTOMER_PAGE_SIZE = 25

/** How many of each kind that has ended the page shows. */
const LATEST = 10

/** The most a search by name looks through, to put them in order. */
const MOST_FOUND = 200

/** The list a cursor belongs to. See src/server/http/cursor.ts. */
export const customerListName = (status?: CustomerStatus) =>
  `ops-customers:${status ?? 'all'}`

/** What each of these customers is called, and how they sign in. */
async function summariesOf(
  db: Executor,
  auth: AuthAdapter,
  rows: readonly Customer[]
): Promise<OpsCustomerSummaryBody[]> {
  const users = await usersById(
    db,
    auth,
    rows.map((row) => row.userId)
  )
  const businesses = await businessNamesOf(
    db,
    rows.filter((row) => row.kind === 'business').map((row) => row.id)
  )
  return rows.map((row) =>
    summaryOf(
      row,
      users.get(row.userId) ?? null,
      businesses.get(row.id) ?? null
    )
  )
}

const summaryOf = (
  customer: Customer,
  user: AuthUser | null,
  businessName: string | null
): OpsCustomerSummaryBody => ({
  id: customer.id,
  kind: customer.kind,
  status: customer.status,
  name: businessName ?? user?.name ?? null,
  email: user?.email ?? null,
  verifiedAt: customer.verifiedAt?.toISOString() ?? null,
  createdAt: customer.createdAt.toISOString(),
  version: customer.version,
})

/** One customer as the list shows them, after something was done to them. */
export async function customerSummary(
  db: Executor,
  auth: AuthAdapter,
  customer: Customer
): Promise<OpsCustomerSummaryBody> {
  const [summary] = await summariesOf(db, auth, [customer])
  return summary
}

interface ListInput {
  status?: CustomerStatus
  limit: number
  /** The person asking. Their own record is left out. */
  viewerId: string
  auth: AuthAdapter
}

const listed = ({ status, viewerId }: ListInput): (SQL | undefined)[] => [
  notOwnedBy(viewerId, customers.id),
  status && eq(customers.status, status),
]

/** One page of the customers, the newest first. */
export async function listOpsCustomers(
  db: Executor,
  input: ListInput & { cursor: PageCursor | null }
): Promise<{ customers: OpsCustomerSummaryBody[]; nextCursor: string | null }> {
  const { cursor, limit } = input
  const { createdAt, id } = customers
  const rows = await db
    .select()
    .from(customers)
    .where(
      and(
        ...listed(input),
        cursor
          ? sql`(${createdAt}, ${id}) < (${cursor.at.toISOString()}::timestamptz, ${cursor.id}::uuid)`
          : undefined
      )
    )
    .orderBy(...newestFirst(createdAt, id))
    // One more than asked for, to learn whether there is a next page
    .limit(limit + 1)
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    customers: await summariesOf(db, input.auth, page),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor(
            { at: last.createdAt, id: last.id },
            customerListName(input.status)
          )
        : null,
  }
}

/** Who a search is about, for a query on customers. */
async function found(
  db: Executor,
  auth: AuthAdapter,
  search: CustomerSearch
): Promise<{ condition: SQL | undefined; isCut: boolean }> {
  switch (search.by) {
    case 'id':
      return { condition: eq(customers.id, search.id), isCut: false }
    case 'email': {
      const users = await auth.users.search(db, { email: search.email }, 1)
      return { condition: ofUsers(users), isCut: false }
    }
    case 'name': {
      const { words } = search
      const users = await auth.users.search(
        db,
        { nameWords: words },
        MOST_FOUND
      )
      const businesses = await businessesNamed(db, words, MOST_FOUND)
      return {
        condition: or(ofUsers(users), inArray(customers.id, businesses)),
        isCut: Math.max(users.length, businesses.length) === MOST_FOUND,
      }
    }
  }
}

const ofUsers = (users: readonly AuthUser[]) =>
  inArray(
    customers.userId,
    users.map((user) => user.id)
  )

/**
 * The customers a search finds, by name. A name that many share finds the
 * first of them, and says that there are more.
 */
export async function searchOpsCustomers(
  db: Executor,
  input: ListInput & { search: CustomerSearch }
): Promise<{ customers: OpsCustomerSummaryBody[]; truncated: boolean }> {
  const { condition, isCut } = await found(db, input.auth, input.search)
  const rows = await db
    .select()
    .from(customers)
    .where(and(...listed(input), condition))
  const all = (await summariesOf(db, input.auth, rows)).sort(
    (a, b) =>
      (a.name ?? '').localeCompare(b.name ?? '', 'en') ||
      a.id.localeCompare(b.id)
  )
  return {
    customers: all.slice(0, input.limit),
    truncated: isCut || all.length > input.limit,
  }
}

// One customer

/** The money of a customer, or null while the ledger does not answer. */
async function positionsIn(
  tx: Tx,
  customerId: string
): Promise<Position[] | null> {
  try {
    return positionsOf(await balances(tx, customerAccountCode(customerId)))
  } catch (error) {
    // Only TigerBeetle is somewhere else. Somebody who has to freeze an
    // account must not wait until it is back
    if (error instanceof LedgerUnreachableError) return null
    throw error
  }
}

/** What each share costs now, or null while market data has no price. */
async function pricesOf(
  shares: readonly InstrumentSymbol[],
  now: Date
): Promise<Map<AssetCode, bigint> | null> {
  try {
    const quotes = await quotesAt(shares, now)
    return new Map(quotes.map(({ symbol, price }) => [symbol, price]))
  } catch (error) {
    if (error instanceof OrderRefusedError) return null
    throw error
  }
}

/** The money of the page: what the ledger has, worth what it is worth now. */
async function moneyView(
  positions: readonly Position[],
  now: Date
): Promise<OpsCustomerBody['money']> {
  const prices = await pricesOf(
    positions
      .filter(({ owned }) => owned !== 0n)
      .map(({ asset }) => asset)
      .filter(isShare),
    now
  )
  const priced = positions.map((position): Holding => {
    const { asset, owned } = position
    const price = prices?.get(asset) ?? null
    return {
      ...position,
      price,
      priceDayAgo: null,
      value:
        owned === 0n
          ? 0n
          : isShare(asset) && price === null
            ? null
            : valueInCents(asset, owned, price),
    }
  })
  return holdingsView({
    asOf: now,
    positions: priced,
    total: priced.reduce<bigint | null>(
      (sum, { value }) => (sum === null || value === null ? null : sum + value),
      0n
    ),
  })
}

/** A move of the status in words for staff, with why and by whom. */
function describeMove(
  move: StateTransition,
  isLast: boolean,
  nameOf: (id: string) => string | null
): TimelineDescription {
  const { toState: state } = move
  const description =
    [statusReasonLabel(move.reason) ?? move.reason, peopleOf(move, nameOf)]
      .map((part) => part?.replace(/\.$/, ''))
      .filter(Boolean)
      .map((part) => `${part}.`)
      .join(' ') || undefined
  if (state === 'restricted') {
    return {
      state,
      title: 'Frozen',
      description,
      tone: isLast ? 'attention' : 'done',
    }
  }
  if (state === 'closed') {
    return { state, title: 'Closed', description, tone: 'failed' }
  }
  return {
    state,
    title: move.fromState === null ? 'Opened' : 'Unfrozen',
    description,
    tone: 'done',
  }
}

/** The open holds on the customer's money, the one that waits longest first. */
async function openHoldsOf(
  tx: Tx,
  customerId: string,
  customerName: string | null
) {
  const { state, createdAt, id } = screeningHolds
  const rows = await tx
    .select()
    .from(screeningHolds)
    .where(and(eq(screeningHolds.customerId, customerId), eq(state, 'open')))
    .orderBy(createdAt, id)
  return rows.map((hold) => holdSummaryOf(hold, customerName))
}

/** The addresses the customer can send to, masked, the newest first. */
async function addressesOf(tx: Tx, customerId: string, now: Date) {
  const destinations = await listDestinations(tx, customerId)
  return destinations.reverse().map((destination) => {
    const view = destinationView(destination, now)
    return {
      id: view.id,
      label: view.label,
      address: maskCounterpartyReference(view.address),
      heldBy: view.details?.heldBy ?? null,
      providerName: view.details?.providerName ?? null,
      usable: view.usable,
      usableAfter: view.usableAfter,
      addedAt: view.createdAt,
    }
  })
}

/** Their latest application, for somebody who may open it. */
async function applicationOf(
  tx: Tx,
  customer: Customer,
  can: (permission: Permission) => boolean
): Promise<OpsCustomerBody['application']> {
  if (customer.kind === 'business') {
    if (!can('ops:kyb:read')) return null
    const latest = await latestBusinessApplicationOf(tx, customer.id)
    return (
      latest && {
        type: 'kyb',
        id: latest.id,
        state: latest.state,
        politicallyExposed: null,
      }
    )
  }
  if (!can('ops:kyc:read')) return null
  const latest = await latestApplicationOf(tx, customer.id)
  return (
    latest && {
      type: 'kyc',
      id: latest.id,
      state: latest.state,
      politicallyExposed: latest.politicallyExposed,
    }
  )
}

/**
 * The page of one customer, or null when there is none this person may see.
 *
 * Everything is read at one moment, so that what is under way never
 * contradicts the balances beside it. With the ledger in TigerBeetle the
 * balances are its own, a moment later. The prices are asked for after
 * that: nothing waits for market data with a snapshot open.
 */
export async function readOpsCustomer(
  db: Db,
  input: {
    customerId: string
    auth: AuthAdapter
    viewer: CustomerViewer
    now: Date
  }
): Promise<OpsCustomerBody | null> {
  const { now } = input
  const read = await readSnapshot(db, async (tx) => {
    const [customer] = await tx
      .select()
      .from(customers)
      .where(
        and(
          eq(customers.id, input.customerId),
          notOwnedBy(input.viewer.id, customers.id)
        )
      )
    if (!customer) return null
    return {
      body: await pageOf(tx, customer, input),
      positions: await positionsIn(tx, customer.id),
    }
  })
  if (!read) return null
  const { body, positions } = read
  return { ...body, money: positions && (await moneyView(positions, now)) }
}

async function pageOf(
  tx: Tx,
  customer: Customer,
  input: { auth: AuthAdapter; viewer: CustomerViewer; now: Date }
): Promise<Omit<OpsCustomerBody, 'money'>> {
  const { auth, viewer, now } = input
  const { permissions } = viewer
  const can = (permission: Permission) => permissions.includes(permission)

  const moves = await timelineOf(tx, CUSTOMER_AGGREGATE_TYPE, customer.id)
  const users = await usersById(tx, auth, [
    customer.userId,
    ...moves.flatMap((move) => [move.actorId, requesterOf(move)]),
  ])
  const nameOf = (id: string) => users.get(id)?.name ?? null
  const user = users.get(customer.userId) ?? null
  const businesses =
    customer.kind === 'business'
      ? await businessNamesOf(tx, [customer.id])
      : null
  const summary = summaryOf(
    customer,
    user,
    businesses?.get(customer.id) ?? null
  )
  const customerName = summary.name

  const latest = {
    cursor: null,
    limit: LATEST,
    viewerId: viewer.id,
    auth,
    now,
  }
  const filters = { customerId: customer.id, hasEnded: true }
  const orderList = { ...latest, view: 'all', filters } as const
  const freeze =
    customer.status === 'restricted'
      ? moves.findLast((move) => move.toState === 'restricted')
      : undefined
  const capabilities = await capabilitiesOf(tx, {
    user: user ?? {
      id: customer.userId,
      email: '',
      name: '',
      twoFactorEnabled: false,
    },
  })

  return {
    ...summary,
    user: {
      id: customer.userId,
      name: user?.name ?? null,
      secondFactor: user?.twoFactorEnabled ?? false,
    },
    frozen: freeze
      ? {
          at: freeze.createdAt.toISOString(),
          reason: freeze.reason,
          reasonLabel: statusReasonLabel(freeze.reason),
          by: freeze.actorId
            ? { id: freeze.actorId, name: nameOf(freeze.actorId) }
            : null,
        }
      : null,
    capabilities: Object.fromEntries(
      ACTIONS.map((action) => {
        const answer = capabilities[action]
        return [
          action,
          answer.allowed
            ? answer
            : { ...answer, label: INELIGIBLE_REASON_STAFF_COPY[answer.reason] },
        ]
      })
    ) as OpsCustomerBody['capabilities'],
    application: await applicationOf(tx, customer, can),
    underWay: await underWayOf(tx, {
      customer,
      customerName,
      permissions,
      now,
    }),
    latest: {
      transfers: can('ops:transfers:read')
        ? (await listOpsTransfers(tx, { ...latest, filters })).transfers.map(
            (transfer) => opsTransferSummaryOf(transfer, customerName)
          )
        : null,
      orders: can('ops:orders:read')
        ? (await listOpsOrders(tx, orderList)).orders
        : null,
      conversions: can('ops:orders:read')
        ? (await listOpsConversions(tx, orderList)).conversions
        : null,
    },
    holds: can('ops:holds:read')
      ? await openHoldsOf(tx, customer.id, customerName)
      : null,
    addresses: can('ops:transfers:read')
      ? await addressesOf(tx, customer.id, now)
      : null,
    timeline: toTimeline(moves, (move) =>
      describeMove(move, move === moves.at(-1), nameOf)
    ),
    approval: await recordApproval(tx, {
      action: 'customer.unfreeze',
      subjectId: customer.id,
      // Always two people, however little is in it
      second: { needed: customer.status === 'restricted', because: null },
      auth,
    }),
    actions: await customerActions(tx, customer, viewer),
    secondFactor: {
      approval: await recordApproval(tx, {
        action: 'second_factor.remove',
        subjectId: customer.id,
        second: { needed: true, because: null },
        auth,
      }),
      actions: await secondFactorActions(tx, {
        customer,
        hasSecondFactor: user?.twoFactorEnabled ?? false,
        viewer,
      }),
    },
    auditTrail: await auditTrail(tx, {
      targetType: 'customer',
      targetId: customer.id,
      permissions,
      auth,
      // A page that is open all day would tell of little else
      except: [CUSTOMER_VIEWED],
    }),
  }
}
