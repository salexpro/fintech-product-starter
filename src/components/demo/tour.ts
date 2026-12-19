import type { PersonaKey } from '~domain/demo/personas'

/**
 * The one-minute tour on the demo page: a withdrawal that screening
 * holds, from the deposit before it to the postings after a person in
 * ops released it, and the webhook that told another system it was
 * done. Each step names who does it and the screen it happens on. A
 * test checks every screen against the pages there are.
 */
export interface TourStep {
  persona: PersonaKey
  /** What to do there, in a sentence or two. */
  what: string
  /** The name of the screen, for the link. */
  screen: string
  href: string
}

export const TOUR: readonly TourStep[] = [
  {
    persona: 'jordan',
    what: 'Deposit dollars from a linked bank account.',
    screen: 'Deposit',
    href: '/app/deposit',
  },
  {
    persona: 'jordan',
    what: 'Buy a share at the price of the moment.',
    screen: 'Trade',
    href: '/app/trade',
  },
  {
    persona: 'jordan',
    what: 'Convert dollars to ACUSD, the test stablecoin.',
    screen: 'Convert',
    href: '/app/convert',
  },
  {
    persona: 'jordan',
    what: 'Withdraw ACUSD to the Watched wallet. It asks for a code, and the dialog offers the one the demo authenticator shows: press Use this code.',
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
    what: "Continue as Riley and release the hold, with Riley's code, offered the same way.",
    screen: 'Holds',
    href: '/ops/holds',
  },
  {
    persona: 'riley',
    what: 'Open the withdrawal under All and look at its postings: the lock, and the settlement once the mock chain confirms the send.',
    screen: 'Transfers in ops',
    href: '/ops/transfers',
  },
  {
    persona: 'morgan',
    what: 'Continue as Morgan, open the webhook endpoint the demo starts with, then its newest delivery: the signed message that told another system the withdrawal settled, and a line saying the sink inside the demo checked its signature.',
    screen: 'Integrations',
    href: '/ops/integrations',
  },
]
