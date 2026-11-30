import {
  getInstrument,
  INSTRUMENTS,
  type InstrumentSymbol,
} from '../money/assets'

/**
 * Simulated prices: a price for every instrument at every moment, with
 * no table and no state behind it.
 *
 * The price is a pure function of the symbol and a time bucket, so the
 * same symbol and time give the same price on any machine, in any
 * process, however often it is asked. A test can work out tomorrow's
 * price, and two instances of the app never disagree.
 *
 * Time is cut into buckets of five seconds. Within a bucket the price
 * does not move.
 *
 * How a price is made. Each instrument has an anchor, the price it
 * moves around. Three waves are added to it, a slow one, a medium one
 * and a fast one. A wave picks a height at fixed points in time, from a
 * hash of the symbol and the point, and moves in a straight line from
 * one point to the next. So the price wanders, and two things are
 * certain:
 *
 * - It stays inside a band around the anchor (BAND_BPS), so it never
 *   reaches zero.
 * - It moves by at most a small step from one bucket to the next
 *   (MAX_STEP_BPS), because every wave is a line between two bounded
 *   heights.
 *
 * Everything is whole numbers. A price is a bigint at the instrument's
 * price scale. The hash works on 32-bit integers with Math.imul and bit
 * operations, and the only division is bigint division, which drops the
 * remainder. No value passes through a float.
 */

/** How long a price holds, in milliseconds. */
export const PRICE_BUCKET_MS = 5_000

/** One hundredth of a percent. */
const BPS = 10_000n

interface Wave {
  /** Buckets from one height to the next. */
  readonly period: number
  /** The most the wave moves the price, in basis points of the anchor. */
  readonly amplitudeBps: bigint
  /** Keeps the waves of one symbol apart. */
  readonly salt: number
}

const WAVES: readonly Wave[] = [
  // An hour, four percent
  { period: 720, amplitudeBps: 400n, salt: 0x51ed270b },
  // Five minutes, one percent
  { period: 60, amplitudeBps: 100n, salt: 0x2c1b3c6d },
  // Thirty seconds, about a tenth of a percent
  { period: 6, amplitudeBps: 12n, salt: 0x7f4a7c15 },
]

/**
 * The price never leaves the anchor by more than this, in basis points
 * of the anchor: the sum of the three waves.
 */
export const BAND_BPS = WAVES.reduce((sum, wave) => sum + wave.amplitudeBps, 0n)

/**
 * The price never moves by more than this from one bucket to the next,
 * in basis points of the anchor. The waves add up to a little under
 * nine, and a tenth of a percent is the round figure above that.
 */
export const MAX_STEP_BPS = 10n

/**
 * The price each instrument moves around, at its price scale. Made up,
 * like the instruments.
 */
export const PRICE_ANCHORS: Record<InstrumentSymbol, bigint> = {
  ACME: 1_284_000n,
  NOVA: 462_500n,
  ORBT: 187_300n,
}

export function isInstrumentSymbol(value: unknown): value is InstrumentSymbol {
  return typeof value === 'string' && Object.hasOwn(INSTRUMENTS, value)
}

/** The bucket a moment falls in: whole buckets since the epoch. */
export function priceBucketOf(at: Date): number {
  const ms = at.getTime()
  if (!Number.isSafeInteger(ms) || ms < 0) {
    throw new RangeError('A price needs a valid time, not before 1970')
  }
  // Whole division: take the remainder off first, so nothing rounds
  return (ms - (ms % PRICE_BUCKET_MS)) / PRICE_BUCKET_MS
}

/** The moment a bucket begins. */
export function priceBucketStart(bucket: number): Date {
  assertBucket(bucket)
  return new Date(bucket * PRICE_BUCKET_MS)
}

function assertBucket(bucket: number) {
  if (!Number.isSafeInteger(bucket) || bucket < 0) {
    throw new RangeError('A price bucket is a whole number, zero or more')
  }
}

/** A 32-bit integer from a symbol, the same everywhere (FNV-1a). */
function seedOf(symbol: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < symbol.length; index += 1) {
    hash = Math.imul(hash ^ symbol.charCodeAt(index), 0x01000193)
  }
  return hash >>> 0
}

/** Mixes two 32-bit integers into one, spread evenly over 32 bits. */
function mix(a: number, b: number): number {
  let hash = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ b
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35)
  return (hash ^ (hash >>> 16)) >>> 0
}

const TWO_TO_32 = 1n << 32n

/** The height of a wave at one of its fixed points: from -amplitude to amplitude. */
function heightAt(seed: number, wave: Wave, point: number, amplitude: bigint) {
  // The point is cut to 32 bits by the bit operations. Good for more
  // than six centuries of five second buckets.
  const hash = mix(seed ^ wave.salt, point >>> 0)
  return (BigInt(hash) * (2n * amplitude + 1n)) / TWO_TO_32 - amplitude
}

/** How far one wave moves the price in a bucket. */
function waveAt(seed: number, wave: Wave, bucket: number, anchor: bigint) {
  const amplitude = (anchor * wave.amplitudeBps) / BPS
  const within = bucket % wave.period
  const point = (bucket - within) / wave.period
  const from = heightAt(seed, wave, point, amplitude)
  const to = heightAt(seed, wave, point + 1, amplitude)
  // A straight line from one height to the next
  return from + ((to - from) * BigInt(within)) / BigInt(wave.period)
}

/**
 * The simulated price of an instrument in a time bucket, at the
 * instrument's price scale. Pure: the same symbol and bucket always
 * give the same price.
 */
export function simulatedPrice(
  symbol: InstrumentSymbol,
  bucket: number
): bigint {
  // Throws for a symbol that is not an instrument
  getInstrument(symbol)
  assertBucket(bucket)
  const anchor = PRICE_ANCHORS[symbol]
  const seed = seedOf(symbol)
  return WAVES.reduce(
    (price, wave) => price + waveAt(seed, wave, bucket, anchor),
    anchor
  )
}

/** The simulated price of an instrument at a moment. */
export function simulatedPriceAt(symbol: InstrumentSymbol, at: Date): bigint {
  return simulatedPrice(symbol, priceBucketOf(at))
}

/** The lowest and highest price an instrument can have. */
export function priceBand(symbol: InstrumentSymbol): {
  low: bigint
  high: bigint
} {
  const anchor = PRICE_ANCHORS[symbol]
  const reach = WAVES.reduce(
    (sum, wave) => sum + (anchor * wave.amplitudeBps) / BPS,
    0n
  )
  return { low: anchor - reach, high: anchor + reach }
}

/** The most a price can move between two buckets next to each other. */
export function maxPriceStep(symbol: InstrumentSymbol): bigint {
  return (PRICE_ANCHORS[symbol] * MAX_STEP_BPS) / BPS
}
