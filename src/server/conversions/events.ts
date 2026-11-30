import 'server-only'

/** What the outbox and the transitions log call a conversion. */
export const CONVERSION_AGGREGATE = 'conversion'

/** The outbox events that move a conversion along. */
export const CONVERSION_EVENTS = {
  /** A conversion was requested: send it to the issuer. */
  created: 'conversion.created',
  /** Time has passed: ask the issuer where it stands. */
  poll: 'conversion.poll',
} as const

/** The name of the sweeper that asks about submitted conversions. */
export const CONVERSION_SWEEPER = 'conversions.poll'
