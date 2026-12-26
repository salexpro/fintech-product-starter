import 'server-only'

import { and, eq } from 'drizzle-orm'

import type { InstrumentSymbol } from '~domain/money/assets'
import { setRoles } from '~server/authz/roles'
import { requestConversion } from '~server/conversions/create'
import { verifyCustomer } from '~server/customers/changes'
import { customerOfUser, type Customer } from '~server/customers/customers'
import { authUser, withdrawalDestinations } from '~server/db/schema'
import { placeOrder } from '~server/orders/place'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import type { Destination } from '~server/transfers/destinations'
import type { Transfer } from '~server/transfers/moves'

import type { WorldCustomer } from './cast'
import type { World } from './drive'

/**
 * What a customer of the world does, through the same functions the
 * routes call, at the world's present moment. Each is recorded as the
 * customer's own doing through the API, as the story tells it.
 */

/** The customer as the actor of what they do. */
const actorOf = (customer: Customer) =>
  ({ type: 'user', id: customer.userId }) as const

/**
 * The clock moves on after each act, so the records of one round keep the
 * order they were made in, in every list.
 */
function after<T>(world: World, made: T): T {
  world.clock.pause()
  return made
}

/** The two linked bank accounts every demo customer has. */
export const CHECKING = 'fs_demo_checking'
export const SAVINGS = 'fs_demo_savings'

/** The customer record of a user who has one. */
export async function customerOf(
  world: World,
  userId: string
): Promise<Customer> {
  const customer = await customerOfUser(world.tx, userId)
  if (!customer) throw new Error(`${userId} has no customer record`)
  return customer
}

/** An address on a customer's list, by what the customer calls it. */
export async function addressOf(
  world: World,
  customer: Customer,
  label: string
): Promise<Destination> {
  const [address] = await world.tx
    .select()
    .from(withdrawalDestinations)
    .where(
      and(
        eq(withdrawalDestinations.customerId, customer.id),
        eq(withdrawalDestinations.label, label)
      )
    )
  if (!address) throw new Error(`${customer.userId} has no address ${label}`)
  return address
}

/**
 * A made-up customer: a user with no password and no authenticator,
 * so nobody can sign in as them, given the customer role as the seed
 * gives it to the personas. Verified at once unless `isVerified` is false.
 */
export async function openWorldCustomer(
  world: World,
  person: WorldCustomer,
  { isVerified = true } = {}
): Promise<Customer> {
  await world.tx.insert(authUser).values({
    id: person.id,
    name: person.name,
    email: person.email,
    emailVerified: true,
  })
  await setRoles(world.tx, {
    userId: person.id,
    roles: ['customer'],
    grantedBy: 'system',
  })
  const customer = await customerOf(world, person.id)
  if (!isVerified) return after(world, customer)
  return verifyCustomer(world.tx, {
    customerId: customer.id,
    actor: { type: 'system' },
    at: world.clock.now,
  })
}

export async function deposit(
  world: World,
  customer: Customer,
  amount: bigint,
  fundingSourceId: string = CHECKING
): Promise<Transfer> {
  const { transfer } = await createDeposit(world.tx, {
    customerId: customer.id,
    amount,
    fundingSourceId,
    actor: actorOf(customer),
    now: world.clock.now,
  })
  return after(world, transfer)
}

export async function withdraw(
  world: World,
  customer: Customer,
  amount: bigint,
  fundingSourceId: string = SAVINGS
): Promise<Transfer> {
  const { transfer } = await createWithdrawal(world.tx, {
    customerId: customer.id,
    amount,
    fundingSourceId,
    actor: actorOf(customer),
    now: world.clock.now,
  })
  return after(world, transfer)
}

/** ACUSD sent to an address on the customer's list. */
export async function send(
  world: World,
  customer: Customer,
  amount: bigint,
  destinationId: string
): Promise<Transfer> {
  const { transfer } = await createWithdrawal(world.tx, {
    customerId: customer.id,
    amount,
    destinationId,
    actor: actorOf(customer),
    now: world.clock.now,
  })
  return after(world, transfer)
}

export async function buy(
  world: World,
  customer: Customer,
  order: {
    symbol: InstrumentSymbol
    quantity: bigint
    /** A limit price, at the price scale. A market order without one. */
    limitPrice?: bigint
  }
) {
  const placed = await placeOrder(world.tx, {
    customerId: customer.id,
    symbol: order.symbol,
    side: 'buy',
    type: order.limitPrice === undefined ? 'market' : 'limit',
    quantity: order.quantity,
    limitPrice: order.limitPrice ?? null,
    now: world.clock.now,
    actor: actorOf(customer),
    trigger: 'api',
  })
  return after(world, placed)
}

/** Dollars converted to ACUSD. */
export async function mint(
  world: World,
  customer: Customer,
  usdAmount: bigint
) {
  const conversion = await requestConversion(world.tx, {
    customerId: customer.id,
    direction: 'mint',
    usdAmount,
    now: world.clock.now,
    actor: actorOf(customer),
    trigger: 'api',
  })
  return after(world, conversion)
}
