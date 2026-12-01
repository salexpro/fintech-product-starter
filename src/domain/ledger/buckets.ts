/**
 * A balance is split into buckets that say what state the value is in.
 * Moving value between two buckets of one account is a journal like any
 * other, so every state change leaves a trail.
 *
 * - `available`: free to use now.
 * - `locked`: set aside for a request of the account holder that is in
 *   flight (a withdrawal, an order, a conversion). It goes back to
 *   `available` if the request fails.
 * - `reserved`: held by the platform to back something, such as the
 *   dollars behind stablecoin in circulation.
 * - `due`: owed and waiting to be delivered or paid.
 * - `pending`: on its way and not final, such as a deposit that has not
 *   settled or a mint that has not confirmed.
 * - `circulation`: stablecoin that exists.
 */
export const BUCKETS = [
  'available',
  'locked',
  'reserved',
  'due',
  'pending',
  'circulation',
] as const

export type Bucket = (typeof BUCKETS)[number]

/** Each bucket in a word or two, for staff reading the ledger. */
export const BUCKET_LABELS: Record<Bucket, string> = {
  available: 'Available',
  locked: 'Locked',
  reserved: 'Reserved',
  due: 'Due',
  pending: 'Pending',
  circulation: 'In circulation',
}

export function isBucket(value: string): value is Bucket {
  return (BUCKETS as readonly string[]).includes(value)
}
