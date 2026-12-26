import type { ConversionState } from '../conversions/conversion'
import type { OrderState } from '../orders/order'
import type { TransferState } from '../transfers/states'
import type { TransferKind, TransferRail } from '../transfers/transfer'

/**
 * What a freeze does to everything a customer has under way, for every
 * state each record can be in when somebody presses the button.
 *
 * The page asks it before the freeze, to say what will stop, and after
 * it, to say what became of each. The code that makes it true is in the
 * handlers that hand something to a provider: each one asks about the
 * customer first (src/server/customers/standing.ts). The table in
 * docs/flows/account-freeze.md is kept the same as this by a test.
 */
export const FREEZE_EFFECTS = [
  /** It has not gone out, and it will not. */
  'stops',
  /** It went out before. A freeze cannot call it back. */
  'left',
  /** An earlier try may have reached the provider. A person asks. */
  'unknown',
  /** It ends in the account, and the account keeps it. */
  'stays',
] as const
export type FreezeEffect = (typeof FREEZE_EFFECTS)[number]

/**
 * The states in which something is under way: asked for, and not at an end.
 * A settled transfer counts as ended, though a bank can still send it back.
 */
export const TRANSFER_STATES_UNDER_WAY = [
  'created',
  'held',
  'exchanging',
  'submitting',
  'submitted',
  'pending',
  'parked',
] as const satisfies readonly TransferState[]
export const ORDER_STATES_UNDER_WAY = [
  'created',
  'submitted',
  'partially_filled',
] as const satisfies readonly OrderState[]
export const CONVERSION_STATES_UNDER_WAY = [
  'locked',
  'submitted',
] as const satisfies readonly ConversionState[]

/** The part of a record under way that the answer depends on. */
export type UnderWayFacts =
  | {
      type: 'transfer'
      kind: TransferKind
      rail: TransferRail
      state: TransferState
      /** For a parked one: the state it was parked from. */
      parkedFrom: TransferState | null
      /**
       * Whether an earlier try may have reached the bank or the custodian.
       * For a parked payout, what its park says.
       */
      mayHaveLeft: boolean
    }
  | {
      type: 'order'
      state: OrderState
      /** Whether an earlier try may have reached the broker. */
      mayHaveLeft: boolean
    }
  | {
      type: 'conversion'
      state: ConversionState
      /** Whether an earlier try may have reached the issuer. */
      mayHaveLeft: boolean
    }

export interface FreezeOutcome {
  effect: FreezeEffect
  /** What a freeze would do to it, while the account is active. */
  before: string
  /** What became of it, once the account is frozen. */
  after: string
}

const outcome = (
  effect: FreezeEffect,
  before: string,
  after: string = before
): FreezeOutcome => ({ effect, before, after })

const PROVIDER_OF_RAIL = { bank: 'bank', chain: 'custodian' } as const

type TransferFacts = Extract<UnderWayFacts, { type: 'transfer' }>

function payoutOutcome(facts: TransferFacts): FreezeOutcome {
  const provider = PROVIDER_OF_RAIL[facts.rail]
  const askProvider = outcome(
    'unknown',
    `An earlier try may have reached the ${provider}. Ask the ${provider}.`
  )
  const isGone = outcome(
    'left',
    facts.rail === 'bank'
      ? 'The bank has it. It cannot be called back.'
      : 'It is on the network. It cannot be called back.'
  )
  switch (facts.state) {
    case 'created':
      return outcome(
        'stops',
        'Not sent yet. A freeze stops it before it goes out.',
        'Not sent. It stops before it goes out.'
      )
    case 'held':
      return outcome(
        'stops',
        'Held by screening. After a freeze a release does not send it.',
        'Held by screening. A release does not send it now.'
      )
    case 'exchanging':
      return outcome(
        'stops',
        'Waits for its Travel Rule record. A freeze stops it here.',
        'Waits for its Travel Rule record. An approval does not send it now.'
      )
    case 'submitting':
      return facts.mayHaveLeft
        ? askProvider
        : outcome(
            'stops',
            `About to go to the ${provider}. A freeze stops it.`,
            `Not sent to the ${provider}. It stops here.`
          )
    case 'submitted':
      return isGone
    case 'parked':
      if (facts.parkedFrom === 'submitted') return isGone
      return facts.mayHaveLeft
        ? askProvider
        : outcome('stops', 'Nothing was sent. It waits for a person to decide.')
    // An end: nothing is under way
    default:
      return outcome('left', 'It has ended.')
  }
}

function depositOutcome(facts: TransferFacts): FreezeOutcome {
  if (facts.state === 'created' && !facts.mayHaveLeft) {
    return outcome(
      'stops',
      'The bank has not been asked for it yet. A freeze ends it.',
      'The bank was not asked for it. It ends here.'
    )
  }
  if (facts.state === 'parked') {
    return outcome('stays', 'It waits for a person to decide.')
  }
  return outcome(
    'stays',
    'On its way in. It stays in the account once it is there.'
  )
}

/** What a freeze does to one record that is under way. */
export function freezeOutcomeOf(facts: UnderWayFacts): FreezeOutcome {
  if (facts.type === 'transfer') {
    return facts.kind === 'withdrawal'
      ? payoutOutcome(facts)
      : depositOutcome(facts)
  }
  if (facts.type === 'order') {
    if (facts.state !== 'created') {
      return outcome(
        'stops',
        'At the broker. A freeze asks the broker to cancel it.',
        'The broker is asked to cancel it. What filled before stays.'
      )
    }
    return facts.mayHaveLeft
      ? outcome(
          'stops',
          'An earlier try may have reached the broker. A freeze asks, and cancels it if it did.',
          'The broker is asked whether it has it, and to cancel it.'
        )
      : outcome(
          'stops',
          'Not at the broker yet. A freeze ends it.',
          'Not sent to the broker. It ends here.'
        )
  }
  if (facts.state === 'locked') {
    return facts.mayHaveLeft
      ? outcome(
          'stays',
          'An earlier try may have reached the issuer. If it did, it finishes and stays in the account.'
        )
      : outcome(
          'stops',
          'Not at the issuer yet. A freeze ends it.',
          'Not sent to the issuer. It ends here.'
        )
  }
  return outcome(
    'stays',
    'The issuer has it. It finishes, and stays in the account.'
  )
}
