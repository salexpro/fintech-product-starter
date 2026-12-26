/** What the screens of orders and of conversions say in the same words. */

/**
 * A decimal string without the zeros at its end: "1.500000" is "1.5"
 * and "2.000000" is "2". Text only, so nothing is rounded.
 */
export function trimDecimal(text: string): string {
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text
}

/** Why the sweeper left a record for a person, in a few words. */
export const STUCK_LABELS = {
  polling_ended: 'Past its time',
  held_back: 'Behind a dead event',
} as const
