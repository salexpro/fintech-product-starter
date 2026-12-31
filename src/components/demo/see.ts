import { DEMO_PATH } from '~lib/auth/paths'
import type { PersonaKey } from '~domain/demo/personas'

/**
 * The moments the landing page tells of, as a place in the demo: who to be,
 * where that is, and what to look at. A card links to the demo page with the
 * moment's name, and the page puts it first, with one button.
 */
interface Seen {
  /** A demo person, or a customer of the visitor's own. */
  as: PersonaKey | 'new_customer'
  /** Not for a new customer, who always starts with the sign-up. */
  to?: string
  /** What to do or to look for there, in a line or two. */
  line: string
}

export const SEE = {
  signup: {
    as: 'new_customer',
    line: 'Sign up as a new customer. No money moves until the check is done, and you pick how it ends.',
  },
  twice: {
    as: 'jordan',
    to: '/app/deposit',
    line: 'Make a deposit and press the button twice, as fast as you can. One deposit shows up.',
  },
  bank: {
    as: 'morgan',
    to: '/ops/transfers?view=stuck',
    line: 'These payments are stuck. Open one to see what happened and what staff can do.',
  },
  account: {
    as: 'casey',
    to: '/app',
    line: "Casey's account was taken over, and staff froze it. Casey can see everything and move nothing.",
  },
  books: {
    as: 'morgan',
    to: '/ops/reconciliation',
    line: "The bank's statements next to the ledger, day by day. Open a day that does not match.",
  },
  quiet: {
    as: 'morgan',
    to: '/ops/alerts',
    line: 'What the app watches, and what it has told the team.',
  },
} as const satisfies Record<string, Seen>
export type SeeKey = keyof typeof SEE

/** The moment a link to the demo page names, or null. */
export const seenFrom = (value: string | string[] | undefined) =>
  typeof value === 'string' && Object.hasOwn(SEE, value)
    ? (value as SeeKey)
    : null

/** Where a card leads: to its moment, or to the tour. */
export const demoLink = (see: SeeKey | 'tour') =>
  see === 'tour' ? `${DEMO_PATH}#tour` : `${DEMO_PATH}?see=${see}`
