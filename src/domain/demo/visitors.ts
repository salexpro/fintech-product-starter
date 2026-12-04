/**
 * Visitors who start the demo as a new customer of their own, instead
 * of as one of the personas. Each one is a real user of the demo's
 * database, made up on the spot, and gone at the nightly reset.
 */

/** How many new customers one address may start in a day. */
export const VISITORS_PER_ADDRESS_PER_DAY = 5

/** How many new customers the whole demo takes in a day. */
export const VISITORS_PER_DAY = 500

/** The days the caps count in: whole UTC days. */
export const VISITOR_CAP_WINDOW_SECONDS = 24 * 60 * 60

/** Where a new customer lands: the first step of onboarding. */
export const VISITOR_START_PATH = '/app/onboarding'

/** Why the demo did not let a visitor in. */
export const DEMO_ERROR_CODES = {
  /** This address started as many new customers as it may today. */
  visitor_limit: 'DEMO_VISITOR_LIMIT',
  /** The demo took as many new customers as it takes today. */
  visitors_full: 'DEMO_VISITORS_FULL',
  /**
   * The persona is not as the demo set them up, so the demo cannot sign
   * in as them, until the nightly reset puts them back.
   */
  persona_unavailable: 'DEMO_PERSONA_UNAVAILABLE',
  /**
   * The persona's second factor is paused by its provider for a few
   * minutes. Signing in as them works again after that.
   */
  persona_busy: 'DEMO_PERSONA_BUSY',
  /**
   * A demo person's email and password were typed into the sign-in
   * form. The demo people are entered from the demo page only.
   */
  persona_sign_in_form: 'DEMO_PERSONA_SIGN_IN_FORM',
  /**
   * An authenticator app could not be set up for this new customer:
   * one is set up already, or the customer started before the demo
   * could do it.
   */
  setup_unavailable: 'DEMO_AUTHENTICATOR_SETUP_UNAVAILABLE',
} as const

/**
 * Why the sign-in form refuses a demo person in demo mode, in the words
 * the form shows.
 */
export const PERSONA_SIGN_IN_FORM_COPY =
  'The demo people are signed in from the demo page, not with a password. Open /demo and pick someone.'

/** "Visitor 4821": a name that is plainly made up, from a number. */
export function visitorName(number: number): string {
  if (!Number.isInteger(number) || number < 1000 || number > 9999) {
    throw new RangeError('A visitor number has four digits')
  }
  return `Visitor ${number}`
}

/**
 * The address of a visitor, under example.org, which can never belong
 * to anyone. `tag` keeps it unique: lowercase letters and digits.
 */
export function visitorEmail(tag: string): string {
  if (!/^[a-z0-9]{8,32}$/.test(tag)) {
    throw new RangeError('A visitor tag is 8 to 32 lowercase letters or digits')
  }
  return `visitor-${tag}@example.org`
}
