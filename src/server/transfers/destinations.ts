import 'server-only'

import { and, asc, eq, isNull } from 'drizzle-orm'

import {
  checkAddress,
  checkLabel,
  checksumAddress,
  destinationUseAt,
  usableAfter,
  type DestinationUse,
} from '~domain/transfers/destinations'
import { travelRuleDueEvent } from '~domain/transfers/events'
import { TRANSFER_ERROR_CODES } from '~domain/transfers/transfer'
import {
  checkAddressDetails,
  type AddressDetails,
  type Recipient,
  type WalletHolder,
} from '~domain/travel-rule/details'
import { API_ERROR_CODES } from '~lib/api/problem'
import { writeAudit } from '~server/audit/write'
import type { Executor, Tx } from '~server/db/client'
import { transfers, withdrawalDestinations } from '~server/db/schema'
import { serverEnv } from '~server/env'
import { ApiProblem } from '~server/http/problem'
import { append } from '~server/outbox/append'
import { counterpartiesOrNull } from '~server/travel-rule/vendor'

import type { MoveActor } from './moves'

/**
 * The addresses outside the platform a customer sends ACUSD to. Adding
 * one is behind step-up in its route, and a send to it waits for the
 * cool-off. Removing one is a timestamp: the row stays, so a transfer
 * that went to it still says where.
 */
export type Destination = typeof withdrawalDestinations.$inferSelect

/** The cool-off of a new address, from DESTINATION_COOL_OFF_HOURS. */
export function coolOffHours(): number {
  return serverEnv().DESTINATION_COOL_OFF_HOURS
}

const invalid = (path: string, message: string) =>
  new ApiProblem({
    status: 422,
    code: API_ERROR_CODES.validation_failed,
    detail: 'The request is not valid.',
    errors: [{ path, message }],
  })

/** A customer's addresses that are not removed, oldest first. */
export function listDestinations(
  db: Executor,
  customerId: string
): Promise<Destination[]> {
  return db
    .select()
    .from(withdrawalDestinations)
    .where(
      and(
        eq(withdrawalDestinations.customerId, customerId),
        isNull(withdrawalDestinations.removedAt)
      )
    )
    .orderBy(
      asc(withdrawalDestinations.createdAt),
      asc(withdrawalDestinations.id)
    )
}

export interface AddDestinationInput {
  customerId: string
  label: string
  address: string
  /** Who holds the wallet, and who receives there. */
  details: AddressDetails
  actor: MoveActor
  requestId?: string
  /** The reading of the caller's clock. The cool-off counts from it. */
  now: Date
  /** Defaults to DESTINATION_COOL_OFF_HOURS. */
  coolOffHours?: number
}

/**
 * Adds an address to a customer's list. It can be sent to once the
 * cool-off has passed.
 *
 * What the customer says of its holder is kept with it, for the Travel
 * Rule record of every send to it (src/server/travel-rule).
 *
 * @throws ApiProblem 422 for a label, an address or details that are
 * not right, 409 DESTINATION_EXISTS for an address already on the list,
 * and 503 when a provider was named and the list of them did not load
 */
export async function addDestination(
  tx: Tx,
  input: AddDestinationInput
): Promise<Destination> {
  const label = checkLabel(input.label)
  if (!label.ok) throw invalid('label', label.message)
  const address = checkAddress(input.address)
  if (!address.ok) throw invalid('address', address.message)

  // The vendor is asked only about a provider the customer named
  const listed =
    input.details.providerId === null ? [] : await counterpartiesOrNull()
  if (listed === null) {
    throw new ApiProblem({
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      detail:
        'The list of providers is not available right now. Try again shortly.',
      retryAfterSeconds: 30,
    })
  }
  const checked = checkAddressDetails(
    input.details,
    listed.map(({ id }) => id)
  )
  if (!checked.ok) throw invalid(`details.${checked.field}`, checked.message)
  const { details } = checked

  const hours = input.coolOffHours ?? coolOffHours()
  const [added] = await tx
    .insert(withdrawalDestinations)
    .values({
      customerId: input.customerId,
      kind: 'chain_address',
      label: label.label,
      address: address.address,
      heldBy: details.heldBy,
      providerId: details.providerId,
      providerName:
        listed.find(({ id }) => id === details.providerId)?.name ?? null,
      recipient: details.recipient,
      recipientName: details.recipientName,
      usableAfter: usableAfter(input.now, hours),
      createdAt: input.now,
      updatedAt: input.now,
    })
    .onConflictDoNothing()
    .returning()
  if (!added) {
    throw new ApiProblem({
      status: 409,
      code: TRANSFER_ERROR_CODES.destination_exists,
      detail: 'This address is on your list already.',
    })
  }

  await writeAudit(tx, {
    actor: input.actor,
    action: 'transfers.destination.added',
    entity: { type: 'withdrawal_destination', id: added.id },
    // A new place money can go is what an account takeover adds first
    severity: 'high',
    trigger: 'api',
    requestId: input.requestId,
    after: {
      label: added.label,
      address: added.address,
      // Not the name of the recipient: the log cannot be edited
      heldBy: added.heldBy,
      providerId: added.providerId,
      recipient: added.recipient,
      usableAfter: added.usableAfter,
    },
  })
  return added
}

/**
 * Takes an address off a customer's list. Removing one that is gone
 * already changes nothing and returns it as it is.
 *
 * A send to it that waits for its Travel Rule record can wait for days,
 * so each gets an event to look at once, and is stopped. The caller
 * starts the background work. Any other send asks when it moves next,
 * and last in the handler of its payout. There it is stopped only if
 * the custodian cannot have it from an earlier try. If it may, the send
 * is parked for a person. One the custodian took goes on.
 *
 * @throws ApiProblem 404 for an address that is not the customer's
 */
export async function removeDestination(
  tx: Tx,
  input: {
    customerId: string
    destinationId: string
    actor: MoveActor
    requestId?: string
    now: Date
  }
): Promise<Destination> {
  const [row] = await tx
    .select()
    .from(withdrawalDestinations)
    .where(
      and(
        eq(withdrawalDestinations.id, input.destinationId),
        eq(withdrawalDestinations.customerId, input.customerId)
      )
    )
    .for('update')
  if (!row) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no address with this id.',
    })
  }
  if (row.removedAt !== null) return row

  const [removed] = await tx
    .update(withdrawalDestinations)
    .set({ removedAt: input.now })
    .where(eq(withdrawalDestinations.id, row.id))
    .returning()
  await writeAudit(tx, {
    actor: input.actor,
    action: 'transfers.destination.removed',
    entity: { type: 'withdrawal_destination', id: row.id },
    severity: 'medium',
    trigger: 'api',
    requestId: input.requestId,
    before: { removedAt: null },
    after: { removedAt: input.now },
  })
  const waiting = await tx
    .select({ id: transfers.id })
    .from(transfers)
    .where(
      and(
        eq(transfers.customerId, row.customerId),
        eq(transfers.destinationId, row.id),
        eq(transfers.state, 'exchanging')
      )
    )
  for (const { id } of waiting) {
    await append(tx, travelRuleDueEvent(id, 'address_removed'))
  }
  return removed
}

/**
 * The address a send of this customer may go to now, locked against
 * removal until the transaction ends.
 *
 * @throws ApiProblem 422 for an address that is not on the customer's
 * list, 409 DESTINATION_DETAILS_NEEDED for one from before the app asked
 * who holds it, and 409 DESTINATION_COOLING_OFF for one still in its
 * cool-off
 */
export async function usableDestination(
  tx: Tx,
  input: { customerId: string; destinationId: string; now: Date }
): Promise<Destination> {
  const [row] = await tx
    .select()
    .from(withdrawalDestinations)
    .where(
      and(
        eq(withdrawalDestinations.id, input.destinationId),
        eq(withdrawalDestinations.customerId, input.customerId)
      )
    )
    .for('share')
  const use: DestinationUse | 'unknown' = row
    ? destinationUseAt(row, input.now)
    : 'unknown'
  if (use === 'unknown' || use === 'removed' || !row) {
    throw invalid('destinationId', 'Choose one of your addresses.')
  }
  if (row.heldBy === null) {
    throw new ApiProblem({
      status: 409,
      code: TRANSFER_ERROR_CODES.destination_details_needed,
      detail:
        'This address does not say who receives money there. Remove it and add it again.',
    })
  }
  if (use === 'cooling_off') {
    throw new ApiProblem({
      status: 409,
      code: TRANSFER_ERROR_CODES.destination_cooling_off,
      detail: `This address was added recently. You can send to it from ${row.usableAfter.toISOString()}.`,
    })
  }
  return row
}

/**
 * Whether the customer has taken an address off their list. One that was
 * removed never comes back, so a yes is final. A no is true at this moment,
 * and until the transaction ends for whoever holds the address
 * (holdDestination).
 *
 * Removing an address is the customer's one lever after spotting an
 * address they did not add, so a send that has not gone out yet asks
 * this at every step.
 */
export async function isDestinationRemoved(
  db: Executor,
  destinationId: string
): Promise<boolean> {
  const [row] = await db
    .select({ removedAt: withdrawalDestinations.removedAt })
    .from(withdrawalDestinations)
    .where(eq(withdrawalDestinations.id, destinationId))
  if (!row) {
    // The foreign key does not let this happen
    throw new Error(`There is no destination ${destinationId}`)
  }
  return row.removedAt !== null
}

/**
 * Keeps an address as it is until the transaction ends. A removal that comes
 * at the same moment waits, so what is handed over either sees the removal
 * or is over before it.
 *
 * Whoever also needs the customer's row has it by now
 * (docs/ledger.md#the-order-of-locks). In the other order, a send that waits
 * for its turn behind a call that hangs would keep the customer from
 * removing the address.
 */
export async function holdDestination(
  tx: Tx,
  destinationId: string
): Promise<void> {
  await tx
    .select({ id: withdrawalDestinations.id })
    .from(withdrawalDestinations)
    .where(eq(withdrawalDestinations.id, destinationId))
    .for('share')
}

/** A destination as its customer sees it. */
export interface DestinationView {
  id: string
  kind: 'chain_address'
  label: string
  address: string
  usableAfter: string
  usable: boolean
  /** What the customer said of its holder. Null in an old row. */
  details: {
    heldBy: WalletHolder
    providerId: string | null
    providerName: string | null
    recipient: Recipient
  } | null
  removedAt: string | null
  version: number
  createdAt: string
}

/**
 * An address for its customer, without the name of a recipient. A write
 * answers with this: its answer is kept for a replay, and a name must
 * not be kept there.
 */
export function destinationView(
  destination: Destination,
  now: Date
): DestinationView {
  return {
    id: destination.id,
    kind: destination.kind,
    label: destination.label,
    address: checksumAddress(destination.address),
    usableAfter: destination.usableAfter.toISOString(),
    usable:
      destination.heldBy !== null &&
      destinationUseAt(destination, now) === 'usable',
    details:
      destination.heldBy !== null && destination.recipient !== null
        ? {
            heldBy: destination.heldBy,
            providerId: destination.providerId,
            providerName: destination.providerName,
            recipient: destination.recipient,
          }
        : null,
    removedAt: destination.removedAt?.toISOString() ?? null,
    version: destination.version,
    createdAt: destination.createdAt.toISOString(),
  }
}

/** The same for a read, with the name the customer gave. */
export const listedDestinationView = (destination: Destination, now: Date) => ({
  ...destinationView(destination, now),
  recipientName: destination.recipientName,
})
