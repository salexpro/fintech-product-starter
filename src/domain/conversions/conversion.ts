import { ASSETS } from '../money/assets'
import { rescale } from '../money/decimal'
import { formatMoney } from '../money/format'
import { defineStateMachine } from '../shared/state-machine'
import type { TimelineDescription } from '../shared/timeline'

/**
 * A conversion between dollars and ACUSD, one to one.
 *
 * `mint` turns dollars into ACUSD and `burn` turns ACUSD into dollars.
 * The amount is always the dollar amount in cents: ACUSD has six
 * decimals, so it holds every two decimal value exactly.
 *
 * The ledger has four steps for each direction: lock, reserve, submit
 * and confirm (src/domain/ledger/templates/conversion.ts). The record
 * has three states that are not final, because reserve and submit are
 * posted together, in one transaction, at the moment the issuer accepts
 * the request. Until then the customer's money stays locked, so it
 * shows in their balances at every step. See docs/flows/conversion.md.
 */
export const CONVERSION_DIRECTIONS = [
  /** Dollars to ACUSD. */
  'mint',
  /** ACUSD to dollars. */
  'burn',
] as const
export type ConversionDirection = (typeof CONVERSION_DIRECTIONS)[number]

export const CONVERSION_STATES = [
  /** Accepted here. What it converts from is locked. */
  'locked',
  /** The issuer accepted it. Reserved and submitted are posted. */
  'submitted',
  /** The chain confirmed it. The customer can use what they asked for. */
  'confirmed',
  /** It did not go through. Every step it took is undone. */
  'failed',
] as const
export type ConversionState = (typeof CONVERSION_STATES)[number]

export const conversionMachine = defineStateMachine({
  name: 'conversion',
  states: CONVERSION_STATES,
  initial: 'locked',
  transitions: {
    locked: ['submitted', 'failed'],
    submitted: ['confirmed', 'failed'],
  },
  terminal: ['confirmed', 'failed'],
})

export function isConversionState(value: unknown): value is ConversionState {
  return conversionMachine.isState(value)
}

export function isConversionFinal(state: ConversionState): boolean {
  return conversionMachine.isTerminal(state)
}

/**
 * The ledger steps a conversion has posted in each state, oldest first.
 * A failure reverts them, last one first.
 */
export const CONVERSION_STEPS_POSTED: Record<
  Exclude<ConversionState, 'failed'>,
  readonly ('locked' | 'reserved' | 'submitted' | 'confirmed')[]
> = {
  locked: ['locked'],
  submitted: ['locked', 'reserved', 'submitted'],
  confirmed: ['locked', 'reserved', 'submitted', 'confirmed'],
}

/**
 * How long to wait before asking the issuer about a conversion again.
 * Quickly at first, since most confirm within seconds, then once a
 * minute.
 */
const POLL_DELAYS_SECONDS = [2, 2, 3, 5, 8, 12, 20, 30, 45, 60] as const

/** The wait before attempt number `attempt` (1 is the first). */
export function conversionPollDelayMs(attempt: number): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError('An attempt is a whole number, one or more')
  }
  const last = POLL_DELAYS_SECONDS.length - 1
  return POLL_DELAYS_SECONDS[attempt - 1 < last ? attempt - 1 : last] * 1000
}

/**
 * How long a conversion is asked about, at most: one day from when the
 * issuer took it (`polling_since`), not from when it was placed. An
 * issuer confirms or fails a mint or a burn within minutes.
 * A conversion still submitted then is no longer polled: it is left
 * for a person, and the sweeper counts it under `stuck` on every run
 * until someone ends it. Without an end, one that never finishes would
 * be asked about once a minute forever.
 */
export const CONVERSION_POLLING_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** What a customer is told: a short fixed list. */
export const CONVERSION_DISPLAY_STATES = [
  'in_progress',
  'confirmed',
  'failed',
] as const
export type ConversionDisplayState = (typeof CONVERSION_DISPLAY_STATES)[number]

export function conversionDisplayState(
  state: ConversionState
): ConversionDisplayState {
  return state === 'locked' || state === 'submitted' ? 'in_progress' : state
}

export const CONVERSION_DISPLAY_LABELS: Record<ConversionDisplayState, string> =
  {
    in_progress: 'In progress',
    confirmed: 'Done',
    failed: 'Failed',
  }

/** The smallest conversion: one dollar. */
export const MIN_CONVERSION_CENTS = 1_00n

/** The largest conversion: one hundred thousand dollars. */
export const MAX_CONVERSION_CENTS = 100_000_00n

/** The limits of one conversion, as a hint for the amount field. */
export const CONVERSION_HINT = `From ${formatMoney(MIN_CONVERSION_CENTS, 'USD')} to ${formatMoney(MAX_CONVERSION_CENTS, 'USD')} per conversion.`

export type ConversionSizeCheck = 'ok' | 'below_minimum' | 'above_maximum'

export function checkConversionSize(cents: bigint): ConversionSizeCheck {
  if (cents < MIN_CONVERSION_CENTS) return 'below_minimum'
  if (cents > MAX_CONVERSION_CENTS) return 'above_maximum'
  return 'ok'
}

/** The asset a conversion takes from the customer, and the one it gives. */
export function conversionAssets(direction: ConversionDirection): {
  from: 'USD' | 'ACUSD'
  to: 'USD' | 'ACUSD'
} {
  return direction === 'mint'
    ? { from: 'USD', to: 'ACUSD' }
    : { from: 'ACUSD', to: 'USD' }
}

/** Why a conversion failed, as stable codes. */
export const CONVERSION_REASONS = {
  /** The issuer refused the request. Nothing was sent to the chain. */
  issuer_rejected: 'ISSUER_REJECTED',
  /** The issuer accepted it, and the chain did not confirm it. */
  chain_failed: 'CHAIN_FAILED',
  /** Staff froze the account before it went to the issuer. */
  account_paused: 'ACCOUNT_PAUSED',
} as const

export type ConversionReason =
  (typeof CONVERSION_REASONS)[keyof typeof CONVERSION_REASONS]

const REASON_COPY: Record<string, string> = {
  ISSUER_REJECTED: 'The issuer did not accept this conversion.',
  CHAIN_FAILED: 'The conversion did not complete on chain.',
  ACCOUNT_PAUSED: 'Your account was paused before this conversion went out.',
}

/** The most of a provider's own words kept with a move. */
const PROVIDER_REASON_MAX = 200

/**
 * A reason the issuer gave, as one of ours. Nothing makes a real issuer
 * send a code: free text such as "R-17 price limit", stored as it came,
 * fails the CHECK on the reason columns and freezes the conversion. A
 * reason of ours is kept; anything else becomes `fallback`, and the
 * issuer's words come back as `providerReason`, for the detail of the
 * transition.
 */
export function conversionReasonFromProvider(
  raw: string | null | undefined,
  fallback: ConversionReason
): { code: ConversionReason; providerReason: string | null } {
  if (
    raw &&
    Object.values(CONVERSION_REASONS).includes(raw as ConversionReason)
  ) {
    return { code: raw as ConversionReason, providerReason: null }
  }
  return {
    code: fallback,
    providerReason: raw ? raw.slice(0, PROVIDER_REASON_MAX) : null,
  }
}

/** A sentence for a reason code. Never the code itself. */
export function conversionReasonCopy(reason: string | null): string | null {
  if (reason === null) return null
  return Object.hasOwn(REASON_COPY, reason)
    ? REASON_COPY[reason]
    : 'The conversion could not be completed.'
}

/** The codes the API answers with when it refuses a conversion. */
export const CONVERSION_ERROR_CODES = {
  /** There is not enough of what the conversion takes. */
  insufficient_funds: 'CONVERSION_INSUFFICIENT_FUNDS',
} as const
export type ConversionErrorCode =
  (typeof CONVERSION_ERROR_CODES)[keyof typeof CONVERSION_ERROR_CODES]

/**
 * What a customer is told about one move of their conversion. A move
 * this does not know comes back null and is left out.
 */
export function describeConversionMove(
  move: { toState: string; reason: string | null },
  conversion: { direction: ConversionDirection; ended?: boolean }
): TimelineDescription | null {
  const words = conversionWords(move, conversion)
  if (words === null) return null
  // The state a customer is shown: `locked` and `submitted` are both
  // `in_progress`
  const state = conversionDisplayState(move.toState as ConversionState)
  return { state, ...words }
}

function conversionWords(
  move: { toState: string; reason: string | null },
  conversion: { direction: ConversionDirection; ended?: boolean }
): Omit<TimelineDescription, 'state'> | null {
  const mint = conversion.direction === 'mint'
  switch (move.toState) {
    case 'locked':
      return {
        title: 'Requested',
        description: mint
          ? 'The dollars for it are set aside.'
          : 'The ACUSD for it is set aside.',
        tone: 'done',
      }
    case 'submitted':
      return {
        title: 'Sent to the issuer',
        description: conversion.ended
          ? 'The request went to the issuer.'
          : mint
            ? 'Your ACUSD is on its way. It shows as pending until the chain confirms it.'
            : 'Your ACUSD is being taken out of circulation.',
        tone: 'current',
      }
    case 'confirmed':
      return {
        title: 'Done',
        description: mint
          ? 'The ACUSD is in your balance.'
          : 'The dollars are in your balance.',
        tone: 'done',
      }
    case 'failed':
      return {
        title: 'Did not go through',
        description: `${
          conversionReasonCopy(move.reason) ??
          'The conversion could not be completed.'
        } Everything that was set aside is back in your balance.`,
        tone: 'failed',
      }
    default:
      return null
  }
}

/**
 * The form that starts a conversion has one state at a time, as the order
 * form does: what its button says, whether it can be pressed, and what is
 * wrong with the amount all come from it.
 */
export const CONVERSION_BUTTON_STATES = [
  'submitting',
  'checking',
  'not_eligible',
  /** The balances failed to load. The person can ask again. */
  'load_failed',
  'loading',
  'enter_amount',
  'below_minimum',
  'above_maximum',
  'insufficient_funds',
  'ready',
] as const
export type ConversionButtonState = (typeof CONVERSION_BUTTON_STATES)[number]

export interface ConversionButtonFacts {
  direction: ConversionDirection
  /** Whether the customer may convert. Null while it is not known. */
  mayConvert: boolean | null
  /** Whether the balances failed to load, with nothing to show. */
  loadFailed: boolean
  /** Whether the balances have arrived. */
  loaded: boolean
  /** The amount entered, in cents. Null for an empty field. */
  cents: bigint | null
  /** What the customer has free of the asset it takes, in cents. */
  available: bigint | null
  submitting: boolean
}

export function conversionButtonState(
  facts: ConversionButtonFacts
): ConversionButtonState {
  if (facts.submitting) return 'submitting'
  if (facts.mayConvert === null) return 'checking'
  if (!facts.mayConvert) return 'not_eligible'
  if (facts.loadFailed) return 'load_failed'
  if (!facts.loaded || facts.available === null) return 'loading'
  if (facts.cents === null || facts.cents <= 0n) return 'enter_amount'
  const size = checkConversionSize(facts.cents)
  if (size !== 'ok') return size
  if (facts.cents > facts.available) return 'insufficient_funds'
  return 'ready'
}

export interface ConversionButtonView {
  state: ConversionButtonState
  /** "Convert $20.00" once that can be sent, and "Convert" before. */
  label: string
  /** Why the button is off, which is never what was typed. Null when it is on. */
  reason: string | null
  disabled: boolean
  /**
   * What is wrong with the amount. The button is on all the same, and a
   * press says this under the field.
   */
  problem: string | null
}

export function conversionButtonView(
  state: ConversionButtonState,
  context: {
    direction: ConversionDirection
    /** The amount entered, in cents. */
    cents: bigint | null
    ineligibleMessage?: string | null
    /**
     * What to say of an amount past a cap of this deployment's own, such as
     * the demo's. It takes the place of the product's limit and of what
     * comes after it.
     */
    overCap?: string | null
  }
): ConversionButtonView {
  const { direction, cents } = context
  const { from } = conversionAssets(direction)
  const on = (problem: string | null) => ({
    state,
    label: 'Convert',
    reason: null,
    disabled: false,
    problem,
  })
  const off = (reason: string) => ({
    ...on(null),
    reason,
    disabled: true,
  })
  const isAboutSize =
    state === 'above_maximum' ||
    state === 'insufficient_funds' ||
    state === 'ready'
  if (context.overCap && isAboutSize) return on(context.overCap)

  switch (state) {
    case 'checking':
      return off('Checking what your account can do.')
    case 'not_eligible':
      return off(
        context.ineligibleMessage || 'Your account cannot convert right now.'
      )
    case 'load_failed':
      return off('Your balance did not load.')
    case 'loading':
      return off('Loading your balance.')
    case 'enter_amount':
      return on('Enter an amount.')
    case 'below_minimum':
      return on(
        `The smallest conversion is ${formatMoney(MIN_CONVERSION_CENTS, 'USD')}.`
      )
    case 'above_maximum':
      return on(
        `The largest conversion is ${formatMoney(MAX_CONVERSION_CENTS, 'USD')}.`
      )
    case 'insufficient_funds':
      return on(
        direction === 'mint'
          ? 'You do not have enough dollars for this.'
          : 'You do not have enough ACUSD for this.'
      )
    case 'submitting':
    case 'ready': {
      if (cents === null) return on(null)
      // Exact: ACUSD has more decimals than a dollar
      const units = rescale(cents, ASSETS.USD.scale, ASSETS[from].scale, 'down')
      return { ...on(null), label: `Convert ${formatMoney(units, from)}` }
    }
  }
}
