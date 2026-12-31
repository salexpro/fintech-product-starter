import type { TourStep } from '~domain/demo/tour'

/**
 * The four steps on the demo page, for somebody who decides whether to
 * start: one payment, from the check that stops it to the books that show
 * where the money went. What to press at each step is in the bar that
 * comes along (words.ts). Here a name in **bold** is one they will see.
 *
 * The demo people are shared, and one visitor can spend what the tour
 * sends, so signing in as Jordan adds some when the balance runs low
 * (src/server/demo/top-up.ts).
 */
export interface TourCard {
  step: TourStep
  title: string
  /** What happens, in a line or two. */
  what: string
}

/**
 * How long a first visit takes, waits included. A test adds up the steps
 * and the waits, and fails when the title says less.
 */
export const TOUR_TITLE = 'A three-minute tour'

/** Under the title, before the button. */
export const TOUR_INTRO =
  'Follow one payment of your own. A bar at the top of every page says what to press, and takes you to the next step.'

export const TOUR_CARDS: readonly TourCard[] = [
  {
    step: 'send',
    title: 'Send money',
    what: 'You are Jordan, a customer. Send 25.00 ACUSD, digital dollars, to **Watched wallet**. A check stops it.',
  },
  {
    step: 'decide',
    title: 'Release it',
    what: 'You are Riley, staff. See why it was stopped, and press **Release**.',
  },
  {
    step: 'tell',
    title: 'See who was told',
    what: 'The exchange that receives the money has to know who pays. It answers within half a minute.',
  },
  {
    step: 'book',
    title: 'Follow the money',
    what: 'The books show it under **Postings**: set aside, then gone, within half a minute.',
  },
]
