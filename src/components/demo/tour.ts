import type { PersonaKey } from '~domain/demo/personas'

/**
 * The tour on the demo page: a withdrawal that screening holds, from
 * the deposit before it to the Travel Rule record and the postings
 * after a person in ops released it, and the webhook that told another
 * system it was done. Each step
 * names who does it, the screen it happens on and what to enter there,
 * so a first-time visitor never has to guess. A test checks every
 * screen against the pages there are.
 *
 * The first three steps bring in what the withdrawal spends. The demo
 * people are shared, so the tour cannot count on what an earlier
 * visitor left Jordan with.
 */
export interface TourStep {
  persona: PersonaKey
  /** What to do there, in a sentence or two. */
  what: string
  /** The name of the screen, for the link. */
  screen: string
  href: string
}

/**
 * How long a first visit takes, waits included. A test adds up the
 * steps and the waits they name, and fails when the title says less.
 */
export const TOUR_TITLE = 'A six-minute tour'

/**
 * For who has time left: the one action that takes two people. Outside
 * the count of the steps and their time.
 */
export const TOUR_EXTRA = {
  persona: 'morgan',
  what: 'From 100.00 on, two people decide. Withdraw 100.00 ACUSD to the Watched wallet as Jordan, ask to release its hold as Riley, then approve the request as Morgan. You play all three.',
  screen: 'Approvals',
  href: '/ops/approvals',
} as const satisfies TourStep

export const TOUR: readonly TourStep[] = [
  {
    persona: 'jordan',
    what: 'Deposit 200.00 dollars from Everyday checking. It shows as processing, and as completed once the mock bank settles it, in about 20 seconds.',
    screen: 'Deposit',
    href: '/app/deposit',
  },
  {
    persona: 'jordan',
    what: 'Buy one share of ACME at the price of the moment. The order sets aside what it could cost, and fills when the mock broker answers.',
    screen: 'Trade',
    href: '/app/trade',
  },
  {
    persona: 'jordan',
    what: 'Convert 30.00 dollars to ACUSD, the test stablecoin. It shows as in progress until the mock chain confirms it, in about 20 seconds.',
    screen: 'Convert',
    href: '/app/convert',
  },
  {
    persona: 'jordan',
    what: 'Withdraw 25.00 ACUSD: choose To an address, then the Watched wallet. It asks for a code, and the dialog offers the one the demo authenticator shows: press Use this code, then Verify.',
    screen: 'Withdraw',
    href: '/app/withdraw',
  },
  {
    persona: 'jordan',
    what: 'See the withdrawal in review: screening held it for a person to decide.',
    screen: 'Transfers',
    href: '/app/transfers',
  },
  {
    persona: 'riley',
    what: "Continue as Riley and open your hold of 25.00 ACUSD, the one made a moment ago: another visitor's cannot be released from your browser. Release it, with Riley's code, offered the same way.",
    screen: 'Holds',
    href: '/ops/holds',
  },
  {
    persona: 'riley',
    what: 'Choose All, and open the record of the 25.00 ACUSD you just released: the address is at an exchange, so the Travel Rule asks that it learns who sends and who receives before the money goes. The record says what was sent, and shows as satisfied once the mock exchange accepts, in about 20 seconds.',
    screen: 'Travel Rule',
    href: '/ops/travel-rule',
  },
  {
    persona: 'riley',
    what: "Open the withdrawal, by the record's own link to its transfer or under All, and look at its postings: the lock, then the settlement once the mock chain confirms the send, in about 20 seconds. Until then it says submitted, and the page updates by itself.",
    screen: 'Transfers in ops',
    href: '/ops/transfers',
  },
  {
    persona: 'morgan',
    what: 'Continue as Morgan, open the webhook endpoint the demo starts with, then the delivery of 25.00 ACUSD made when yours settled: the signed message that told another system, and a line saying the sink inside the demo checked its signature.',
    screen: 'Integrations',
    href: '/ops/integrations',
  },
]
