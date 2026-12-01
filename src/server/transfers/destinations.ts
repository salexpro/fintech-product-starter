import 'server-only'

import { and, asc, eq, isNull } from 'drizzle-orm'

import {
  checkAddress,
  checkLabel,
  destinationUseAt,
  usableAfter,
  type DestinationUse,
} from '~domain/transfers/destinations'
import { TRANSFER_ERROR_CODES } from '~domain/transfers/transfer'
import { API_ERROR_CODES } from '~lib/api/problem'
import { writeAudit } from '~server/audit/write'
import type { Executor, Tx } from '~server/db/client'
import { withdrawalDestinations } from '~server/db/schema'
import { serverEnv } from '~server/env'
import { ApiProblem } from '~server/http/problem'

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
 * @throws ApiProblem 422 for a label or an address that is not one, and
 * 409 DESTINATION_EXISTS for an address already on the list
 */
export async function addDestination(
  tx: Tx,
  input: AddDestinationInput
): Promise<Destination> {
  const label = checkLabel(input.label)
  if (!label.ok) throw invalid('label', label.message)
  const address = checkAddress(input.address)
  if (!address.ok) throw invalid('address', address.message)

  const hours = input.coolOffHours ?? coolOffHours()
  const [added] = await tx
    .insert(withdrawalDestinations)
    .values({
      customerId: input.customerId,
      kind: 'chain_address',
      label: label.label,
      address: address.address,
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
      usableAfter: added.usableAfter,
    },
  })
  return added
}

/**
 * Takes an address off a customer's list. Removing one that is gone
 * already changes nothing and returns it as it is.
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
  return removed
}

/**
 * The address a send of this customer may go to now, locked against
 * removal until the transaction ends.
 *
 * @throws ApiProblem 422 for an address that is not on the customer's
 * list, and 409 DESTINATION_COOLING_OFF for one still in its cool-off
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
 * Whether the customer has taken an address off their list. The row is
 * locked FOR SHARE, so a removal that comes at the same moment waits
 * until this transaction ends: a send either sees the removal or is
 * handed over before it.
 *
 * Removing an address is the customer's one lever after spotting an
 * address they did not add, so a send that has not gone out yet asks
 * this before it is handed to the custodian.
 */
export async function isDestinationRemoved(
  tx: Tx,
  destinationId: string
): Promise<boolean> {
  const [row] = await tx
    .select({ removedAt: withdrawalDestinations.removedAt })
    .from(withdrawalDestinations)
    .where(eq(withdrawalDestinations.id, destinationId))
    .for('share')
  if (!row) {
    // The foreign key does not let this happen
    throw new Error(`There is no destination ${destinationId}`)
  }
  return row.removedAt !== null
}

/** A destination as its customer sees it. */
export interface DestinationView {
  id: string
  kind: 'chain_address'
  label: string
  address: string
  usableAfter: string
  usable: boolean
  removedAt: string | null
  version: number
  createdAt: string
}

export function destinationView(
  destination: Destination,
  now: Date
): DestinationView {
  return {
    id: destination.id,
    kind: destination.kind,
    label: destination.label,
    address: destination.address,
    usableAfter: destination.usableAfter.toISOString(),
    usable: destinationUseAt(destination, now) === 'usable',
    removedAt: destination.removedAt?.toISOString() ?? null,
    version: destination.version,
    createdAt: destination.createdAt.toISOString(),
  }
}
