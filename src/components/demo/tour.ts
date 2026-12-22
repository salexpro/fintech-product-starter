import type { PersonaKey } from '~domain/demo/personas'
import { BUSINESS_START_PATH } from '~domain/demo/visitors'

/**
 * The tour on the demo page: one payment, from the check that stops it
 * to the books that show where the money went. Each step says what the
 * visitor will see and why it matters, then where to press. A test
 * checks every screen against the pages there are.
 *
 * The demo people are shared, so an earlier visitor may have spent what
 * the tour sends. The world gives Jordan enough ACUSD for 80 tours
 * (src/server/demo/world/cast.ts), and the first step has a note for
 * when even that is gone.
 */
export interface TourStep {
  persona: PersonaKey
  /** What they will see, why it matters and what to press. */
  what: string
  /** Only for a visitor who finds the demo spent: what to do first. */
  ifShort?: string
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
    what: 'You are a customer sending digital dollars, called ACUSD, and a check stops the payment before any money leaves. Choose To an address, enter 25.00, pick Watched wallet and press Withdraw. When it asks for a code, press Use this code, then Verify.',
    ifShort:
      'If Jordan has less than 25.00 ACUSD left, first convert 30.00 dollars under Convert.',
    screen: 'Withdraw',
    href: '/app/withdraw',
  },
  {
    persona: 'riley',
    what: "Now you are the staff who decide. Open your hold of 25.00 ACUSD, the one made a moment ago: another visitor's cannot be released from your browser. Press Release, and use the code the same way.",
    screen: 'Holds',
    href: '/ops/holds',
  },
  {
    persona: 'riley',
    what: 'The money goes to an exchange, which must first be told who sends it and who receives it. Choose All and open your 25.00 ACUSD, the newest, to see what it was told. It says Satisfied once the exchange accepts, within half a minute.',
    screen: 'Travel Rule',
    href: '/ops/travel-rule',
  },
  {
    persona: 'riley',
    what: 'The books show where the money went. Choose All, open your 25.00 ACUSD, the newest, and scroll to Postings: first the money is locked, then it leaves, within half a minute. The page updates by itself.',
    screen: 'Transfers in ops',
    href: '/ops/transfers',
  },
]

/** One thing to try after the tour, outside its steps and its time. */
export interface MoreToTry {
  title: string
  /** Who does it, in the words of the page. */
  who: string
  what: string
  /** A new customer of one's own starts at one place, whatever the link. */
  as: PersonaKey | 'new_business'
  links: readonly { screen: string; href: string }[]
}

export const MORE_TO_TRY: readonly MoreToTry[] = [
  {
    title: 'When the bank disagrees',
    who: 'Morgan',
    what: "Every day the app compares its own books with the bank's statement. Open the day with two breaks: a fee the bank kept, and money nobody can place. Another visitor may have settled them already.",
    as: 'morgan',
    links: [{ screen: 'Reconciliation', href: '/ops/reconciliation' }],
  },
  {
    title: 'Two people for a bigger amount',
    who: 'Jordan, Riley and Morgan',
    what: 'From 100.00 on, no one person can let a payment go. Withdraw 100.00 ACUSD to the Watched wallet as Jordan, ask to release its hold as Riley, then approve the request as Morgan, under Approvals.',
    as: 'jordan',
    links: [{ screen: 'Withdraw', href: '/app/withdraw' }],
  },
  {
    title: 'A business applies',
    who: 'You, then Riley',
    what: 'See what a company is asked before it can hold money: who owns it and who controls it. Apply for a made-up one, then continue as Riley in this browser and decide it yourself, under Business reviews.',
    as: 'new_business',
    links: [{ screen: 'Start as a business', href: BUSINESS_START_PATH }],
  },
  {
    title: 'Deposit, trade and convert',
    who: 'Jordan',
    what: 'Money shows as on its way until it has really arrived. Deposit 200.00 dollars, buy one share of ACME or convert 30.00 dollars to ACUSD, and watch each one finish.',
    as: 'jordan',
    links: [
      { screen: 'Deposit', href: '/app/deposit' },
      { screen: 'Trade', href: '/app/trade' },
      { screen: 'Convert', href: '/app/convert' },
    ],
  },
  {
    title: 'Telling another system',
    who: 'Morgan',
    what: 'When a payment is done, the app sends a signed message, so another system can trust it. After the tour, open the webhook endpoint, then the delivery of your 25.00 ACUSD, and find Signature checked.',
    as: 'morgan',
    links: [{ screen: 'Integrations', href: '/ops/integrations' }],
  },
]
