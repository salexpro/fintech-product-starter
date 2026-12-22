import type { PersonaKey } from '~domain/demo/personas'

/**
 * The tour on the demo page: one payment, from the check that stops it
 * to the books that show where the money went. Four short cards: a first
 * visit scans, and does not read. A test checks every screen against the
 * pages there are.
 *
 * The demo people are shared, so an earlier visitor may have spent what
 * the tour sends. The world gives Jordan enough ACUSD for 80 tours
 * (src/server/demo/world/cast.ts).
 */
export interface TourStep {
  persona: PersonaKey
  title: string
  /** What to press and what they will see, in a line or two. */
  what: string
  /** The name of the screen, for the link. */
  screen: string
  href: string
}

/**
 * How long a first visit takes, waits included. A test adds up the
 * steps and the waits they name, and fails when the title says less.
 */
export const TOUR_TITLE = 'A three-minute tour'

export const TOUR: readonly TourStep[] = [
  {
    persona: 'jordan',
    title: 'Send money',
    what: 'Choose To an address, send 25.00 ACUSD, digital dollars, to the Watched wallet, then press Use this code and Verify. A check stops it.',
    screen: 'Withdraw',
    href: '/app/withdraw',
  },
  {
    persona: 'riley',
    title: 'Let it go',
    what: 'You are staff now. Release your 25.00 ACUSD: it is near the end of the list, and only yours can be released from your browser.',
    screen: 'Holds',
    href: '/ops/holds',
  },
  {
    persona: 'riley',
    title: 'See who was told',
    what: 'The receiving exchange has to know who is paying. Under All, open your 25.00 ACUSD, the newest. It says Satisfied within half a minute.',
    screen: 'Travel Rule',
    href: '/ops/travel-rule',
  },
  {
    persona: 'riley',
    title: 'Follow the money',
    what: 'Under All, open your 25.00 ACUSD, the newest, and scroll to Postings. The money is set aside, then it leaves, within half a minute.',
    screen: 'Transfers in ops',
    href: '/ops/transfers',
  },
]
