import { outOfDollars, usedCents, type DollarAsset } from '../money/dollars'
import { formatMoney } from '../money/format'
import type { TransferKind } from '../transfers/transfer'
import {
  DAY_MS,
  LEVEL_LIMITS,
  type LevelNow,
  type LimitLevel,
  type LimitWindow,
} from './levels'
import type { HeldDeposits, LimitUse, Room, UnsettledSales } from './room'

/** The room in words, for the line under an amount and for a refusal. */

const MINUTE_MS = 60_000

const LOCALE = 'en-US'

/** A date in a time zone as a count of days, to tell how far two are apart. */
function dayOf(at: Date, timeZone: string | undefined): number {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone }).format(at)
  return Date.parse(day) / DAY_MS
}

/**
 * When something is free, as exact as it has to be: the time on the day
 * itself and the day before, and the date alone further off. It is rounded
 * up to the minute, so nobody is told to try too early.
 *
 * The browser leaves `timeZone` out and gets its own. The server has none to
 * go by, so it says UTC, and the time always.
 */
export function freeFrom(at: Date, now: Date, timeZone?: 'UTC'): string {
  const from = new Date(Math.ceil(at.getTime() / MINUTE_MS) * MINUTE_MS)
  const words = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(LOCALE, { ...options, timeZone }).format(from)
  const date = words({ month: 'long', day: 'numeric' })
  if (timeZone === 'UTC') {
    const time = words({ timeStyle: 'short', hourCycle: 'h23' })
    return `${date}, ${time} UTC`
  }
  const time = words({ timeStyle: 'short' })
  const days = dayOf(from, timeZone) - dayOf(now, timeZone)
  if (days === 0) return time
  return days === 1 ? `tomorrow at ${time}` : date
}

const VERBS: Record<TransferKind, string> = {
  withdrawal: 'send',
  deposit: 'deposit',
}

export interface RoomWordsInput {
  kind: TransferKind
  asset: DollarAsset
  room: Room
  /** The customer's limits for this kind, as sums of dollars. */
  limits: Readonly<Record<LimitWindow, bigint>>
  /** What the bank can still take back, as a sum of dollars. */
  held: bigint
  /** What the broker has not paid for yet, as a sum of dollars. */
  unsettled: bigint
  now: Date
  timeZone?: 'UTC'
}

const usd = (sum: bigint) => formatMoney(outOfDollars('USD', sum), 'USD')

/** "You can send $942.74 now. $500.00 more from December 29." */
function howMuch({ kind, asset, room, now, timeZone }: RoomWordsInput): string {
  const verb = VERBS[kind]
  const { next } = room
  const from = next && freeFrom(next.at, now, timeZone)
  if (room.now > 0n) {
    const line = `You can ${verb} ${formatMoney(room.now, asset)} now.`
    return next
      ? `${line} ${formatMoney(next.more, asset)} more from ${from}.`
      : line
  }
  if (next)
    return `You can ${verb} ${formatMoney(next.more, asset)} from ${from}.`
  return room.stop === 'BALANCE'
    ? `You have no ${asset === 'USD' ? 'dollars' : asset} to ${verb}.`
    : `You cannot ${verb} anything now.`
}

/**
 * The same, for the line under an amount, which comes without a reason. When
 * a sale is what it waits for, it says so: "$300.00 more from December 28,
 * when the broker has paid for shares you sold."
 */
export function roomLine(input: RoomWordsInput): string {
  const line = howMuch(input)
  const { next, stop } = input.room
  return stop === 'SALE_NOT_SETTLED' && next
    ? line.replace(/\.$/, ', when the broker has paid for shares you sold.')
    : line
}

/**
 * What of a balance cannot leave yet, for the line under what can: "Another
 * $500.00 can leave from December 29." Null when all of it can. That nothing
 * leaves after a recovery comes with its reason.
 */
export function restLine(input: RoomWordsInput, has: bigint): string | null {
  const { asset, room, now, timeZone } = input
  if (room.stop === 'RECOVERY_HOLD') return roomRefusal(input)
  const rest = has - room.now
  if (room.stop === 'BALANCE' || rest <= 0n) return null
  const sum = `${room.now > 0n ? 'Another ' : ''}${formatMoney(rest, asset)}`
  const later = `${sum} cannot leave yet.`
  if (!room.next) return later
  const { at, more } = room.next
  const from = `${freeFrom(at, now, timeZone)}${
    room.stop === 'SALE_NOT_SETTLED'
      ? ', when the broker has paid for shares you sold'
      : ''
  }`
  return more >= rest
    ? `${sum} can leave from ${from}.`
    : `${later} From ${from}, ${formatMoney(more, asset)} of it can.`
}

/** Why more than that cannot move. */
export function roomReason({
  asset,
  room,
  limits,
  held,
  unsettled,
}: RoomWordsInput): string {
  switch (room.stop) {
    case 'BALANCE':
      return `You have ${formatMoney(room.now, asset)} available.`
    case 'RECOVERY_HOLD':
      return 'You got back into your account a short while ago. To keep your money safe, none of it leaves yet.'
    case 'LIMIT_24_HOURS':
      return `Your limit is ${usd(limits.day)} in 24 hours.`
    case 'LIMIT_30_DAYS':
      return `Your limit is ${usd(limits.month)} in 30 days.`
    case 'DEPOSIT_NOT_CLEARED':
      return `Your bank can still take back ${usd(held)} of what you deposited, so that much has to stay.`
    case 'SALE_NOT_SETTLED':
      return `${usd(unsettled)} from shares you sold has not settled yet.`
  }
}

/** Both, for an amount there is no room for. */
export function roomRefusal(input: RoomWordsInput): string {
  const reason = roomReason(input)
  // What they have is all there is to say of a balance
  return input.room.stop === 'BALANCE' ? reason : `${reason} ${howMuch(input)}`
}

/** "$300.00 of $2,000.00", for a bar. What is used may be more than that. */
export const usedOfLimit = ({ limit, used }: LimitUse): string =>
  `${formatMoney(usedCents(used), 'USD')} of ${usd(limit)}`

/**
 * When and how the bank stops being able to take deposits back. The day is
 * that of the last one, so a part may leave earlier: the line under the amount
 * says how much, and when.
 */
export function heldLine(
  { amount, clearAt }: HeldDeposits,
  now: Date,
  timeZone?: 'UTC'
): string | null {
  if (amount === 0n) return null
  const until = clearAt
    ? `, and it cannot all leave before ${freeFrom(clearAt, now, timeZone)}`
    : ''
  return `Your bank can still take back ${formatMoney(usedCents(amount), 'USD')} of what you deposited. You can trade and convert what is left of it${until}.`
}

/**
 * What became of shares somebody sold, until the broker has paid for the last
 * of them. Something else may hold the same money for longer, so it says
 * before which day it cannot all leave, and not from which day it can.
 */
export function unsettledLine(
  { amount, settlesAt }: UnsettledSales,
  now: Date,
  timeZone?: 'UTC'
): string | null {
  if (settlesAt === null) return null
  return `${usd(amount)} from shares you sold has not settled yet. You can trade and convert what is left of it, and it cannot all leave before ${freeFrom(settlesAt, now, timeZone)}.`
}

/** What a level lets through, for the staff who choose one. */
export function levelWords(level: LimitLevel): string {
  const { withdrawal, deposit } = LEVEL_LIMITS[level]
  return `Up to ${usd(withdrawal.day)} may leave in 24 hours and ${usd(withdrawal.month)} in 30 days, and up to ${usd(deposit.day)} and ${usd(deposit.month)} may come in.`
}

/** What a customer may do on the level that begins by itself. */
export function nextLevelLine(
  kind: TransferKind,
  next: LevelNow['next'],
  now: Date,
  timeZone?: 'UTC'
): string | null {
  if (!next) return null
  const { day, month } = LEVEL_LIMITS[next.level][kind]
  return `From ${freeFrom(next.at, now, timeZone)} you can ${VERBS[kind]} up to ${usd(day)} in 24 hours and ${usd(month)} in 30 days.`
}
