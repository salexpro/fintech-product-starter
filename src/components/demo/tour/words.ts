import type { PersonaKey } from '~domain/demo/personas'
import { DEMO_SECOND_APPROVAL_FROM } from '~domain/demo/second-approval'
import { TOUR_AMOUNT, type TourSay, type TourWay } from '~domain/demo/tour'
import { siteConfig } from '~lib/site'

/**
 * Every word of the tour's bar. It is read on a phone, by somebody in a
 * hurry whose first language may not be English: one or two short
 * sentences, and what to press in **bold**, by the name the screen has.
 *
 * An end-to-end test follows the bar alone, and presses each bold name
 * (test/e2e/demo/tour.spec.ts). When a screen renames a button, that
 * test fails, and the name changes here.
 */
export const TOUR_WORDS: Record<TourSay, string> = {
  'send.form': `Choose **To an address**, type **${TOUR_AMOUNT}**, choose **Watched wallet**, then press **Send**.`,
  'send.not_jordan': 'This step is for Jordan, a customer with money to send.',
  'send.short':
    'Every visitor is the same Jordan, and somebody has spent the ACUSD. Continue as Jordan again, and there is enough.',
  'send.checking': 'A check is looking at your payment.',
  'send.unstopped':
    'Nothing was wrong with that payment, so it went through. Send one to **Watched wallet**, and a check stops it.',
  'send.done':
    'A check stopped your payment. Jordan only reads that it is in review. Staff read why.',
  'decide.release':
    "Fraud reports name this wallet, but it is Jordan's own account at an exchange. Press **Release** and pick **False match**.",
  'decide.ask': `From ${DEMO_SECOND_APPROVAL_FROM} on, two people decide. Press **Ask to release** and say why.`,
  'decide.asked':
    'You asked, and nothing has moved yet. A second person has to agree.',
  'decide.agree':
    'Somebody else asked to let this payment go. Press **Approve** to agree.',
  'decide.not_staff': 'This step is for Riley, who may decide.',
  'decide.released':
    'You let the payment go. The record keeps who decided, and when.',
  'decide.refused':
    'You said no. Nothing was sent, and Jordan has the money back.',
  'tell.waiting':
    'Before the money leaves, the exchange that receives it has to know who pays. It answers within half a minute.',
  'tell.done':
    'The exchange that receives the money was told who pays, and said yes. That is the Travel Rule.',
  'tell.failed': 'The payment did not go out, and Jordan has the money back.',
  'tell.parked': 'This payment waits for a person now.',
  'book.waiting':
    'See **Postings**: the money is set aside. It leaves within half a minute.',
  paused:
    'Somebody in the console has paused the work that moves this payment. It goes on by itself within ten minutes.',
  late: 'This takes longer than usual. It goes on by itself, so you can wait here or look around.',
  'end.left':
    'That was one payment: stopped, decided, sent and booked. **Postings** shows where the money went.',
  'end.left_away': 'That was one payment: stopped, decided, sent and booked.',
  'end.refused': 'That was one payment: stopped, refused and given back.',
  'end.failed': 'That was one payment: stopped, decided and given back.',
  'end.parked':
    'That was one payment: stopped, decided, and waiting for a person again.',
  'end.limit':
    'You have sent as much as Jordan may. The demo starts fresh every night, so the tour is open again tomorrow.',
}

/** The button that leads on. */
export const TOUR_WAYS: Record<TourWay, string> = {
  as_jordan: 'Continue as Jordan',
  open_form: 'Open the form',
  back_to_form: 'Back to the form',
  as_riley: 'Continue as Riley',
  decide: 'Next: decide as staff',
  open_payment: 'Open your payment',
  agree: 'Next: agree as Morgan',
  open_request: 'Open the request',
  tell: 'Next: see who was told',
  open_record: 'Open the record',
  book: 'Next: follow the money',
}

/** The two ways on from the end. */
export const TOUR_END_WAYS = {
  console: 'What else needs attention',
  author: `Talk to ${siteConfig.author.name}`,
} as const

/** Who the visitor is, said in every step: they change person on the way. */
export const TOUR_PEOPLE: Record<PersonaKey, string> = {
  jordan: 'You are Jordan, a customer',
  sam: 'You are Sam, a customer',
  dana: 'You are Dana, a customer',
  casey: 'You are Casey, a customer',
  riley: 'You are Riley, staff',
  morgan: 'You are Morgan, staff',
  avery: 'You are Avery, an auditor',
}

/** What the page has to show for the words to make sense. */
export interface TourTarget {
  /** How its text on the screen starts. */
  name: string
  /**
   * `middle` for something to press. `top` for a heading, with what is
   * under it.
   */
  at: 'middle' | 'top'
}

const POSTINGS: TourTarget = { name: 'Postings', at: 'top' }

/** Where the page scrolls to when a step opens, if it is out of sight. */
export const TOUR_TARGETS: Partial<Record<TourSay, TourTarget>> = {
  'send.form': { name: 'To an address', at: 'middle' },
  'send.unstopped': { name: 'To an address', at: 'middle' },
  'decide.release': { name: 'Release', at: 'middle' },
  'decide.ask': { name: 'Ask to release', at: 'middle' },
  'decide.agree': { name: 'Approve', at: 'middle' },
  'book.waiting': POSTINGS,
  'end.left': POSTINGS,
  'end.refused': POSTINGS,
  'end.failed': POSTINGS,
}

/** The words, with every other part a name on the screen. */
export const partsOf = (words: string): string[] => words.split('**')

/** The names in the words, in the order to press them. */
export const namesIn = (words: string): string[] =>
  partsOf(words).filter((_, index) => index % 2 === 1)
