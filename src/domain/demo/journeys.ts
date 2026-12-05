/**
 * In the demo, every visitor who picks Riley is the same Riley. Without
 * a rule, one visitor as Riley could reject the hold another visitor
 * is about to release, and spoil their tour.
 *
 * So each browser gets a journey of its own when the demo page signs it
 * in or starts a new customer. What a customer does in demo mode is
 * recorded with the journey of the browser that did it: a transfer, an
 * order, a conversion, an identity application. A hold opened from a
 * transfer belongs to the journey of its transfer.
 *
 * An ops action on such a record is open only to a caller whose browser
 * holds the same journey. A record with no journey, such as one the
 * demo world made, stays open to every visitor. Outside demo mode none
 * of this is asked. See docs/demo.md.
 */

/** Why an ops action on a record is not open in the demo. */
export const DEMO_JOURNEY_CODES = {
  /** The record was made in another visitor's tour, from another browser. */
  other_tour: 'DEMO_OTHER_TOUR',
} as const

/** The staff people of the demo, by the name a visitor picks them by. */
export type DemoStaffName = 'Riley' | 'Morgan'

/**
 * The sentence for a record of another visitor's tour, naming the staff
 * person whose role fits the action.
 */
export function otherTourMessage(staff: DemoStaffName): string {
  return `This belongs to another visitor's tour; continue as ${staff} from the same browser that made it.`
}

/**
 * The two journeys an action compares, in demo mode only: the one the
 * record was made in, or null when it has none, and the one the
 * caller's browser holds, or null when it holds none.
 */
export interface JourneyCheck {
  record: string | null
  caller: string | null
}

/**
 * Whether the caller may act on the record as far as journeys go. With
 * no check, as outside demo mode, and for a record with no journey, the
 * answer is yes. Otherwise the caller's browser holds the same journey.
 */
export function isSameTour(check: JourneyCheck | undefined): boolean {
  if (check === undefined || check.record === null) return true
  return check.caller !== null && check.caller === check.record
}
