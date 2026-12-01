import { describe, expect, it } from 'vitest'

import { isReasonCode } from '../shared/reason-code'
import { InvalidTransitionError } from '../shared/state-machine'
import {
  checkConversionSize,
  CONVERSION_BUTTON_STATES,
  CONVERSION_DIRECTIONS,
  CONVERSION_DISPLAY_LABELS,
  CONVERSION_DISPLAY_STATES,
  CONVERSION_REASONS,
  CONVERSION_STATES,
  CONVERSION_STEPS_POSTED,
  conversionAssets,
  conversionButtonState,
  conversionButtonView,
  conversionDisplayState,
  conversionMachine,
  conversionPollDelayMs,
  conversionReasonCopy,
  describeConversionMove,
  MAX_CONVERSION_CENTS,
  MIN_CONVERSION_CENTS,
  type ConversionButtonFacts,
  type ConversionButtonState,
  type ConversionState,
  conversionReasonFromProvider,
} from './conversion'

describe('conversionMachine', () => {
  it('allows exactly the moves of lock, submit and confirm, and a failure from each', () => {
    const allowed = new Set([
      'locked -> submitted',
      'locked -> failed',
      'submitted -> confirmed',
      'submitted -> failed',
    ])
    for (const from of CONVERSION_STATES) {
      for (const to of CONVERSION_STATES) {
        expect(
          conversionMachine.canTransition(from, to),
          `${from} -> ${to}`
        ).toBe(allowed.has(`${from} -> ${to}`))
      }
    }
    expect(conversionMachine.initial).toBe('locked')
    expect([...conversionMachine.terminal].sort()).toEqual([
      'confirmed',
      'failed',
    ])
  })

  it('never leaves a final state', () => {
    for (const from of conversionMachine.terminal) {
      expect(() => conversionMachine.assertTransition(from, 'locked')).toThrow(
        InvalidTransitionError
      )
    }
  })

  it('has reserve and submit posted together, never one without the other', () => {
    for (const steps of Object.values(CONVERSION_STEPS_POSTED)) {
      expect(steps.includes('reserved')).toBe(steps.includes('submitted'))
    }
    expect(CONVERSION_STEPS_POSTED.locked).toEqual(['locked'])
  })
})

describe('what a customer is told', () => {
  it('has three states for people', () => {
    const shown = CONVERSION_STATES.map(conversionDisplayState)
    expect(shown).toEqual(['in_progress', 'in_progress', 'confirmed', 'failed'])
    for (const state of shown)
      expect(CONVERSION_DISPLAY_LABELS[state]).toBeTruthy()
  })

  it('describes every state, by direction, and nothing else', () => {
    for (const direction of CONVERSION_DIRECTIONS) {
      for (const state of CONVERSION_STATES) {
        expect(
          describeConversionMove(
            { toState: state, reason: null },
            { direction }
          )
        ).not.toBeNull()
      }
      expect(
        describeConversionMove(
          { toState: 'reserved', reason: null },
          { direction }
        )
      ).toBeNull()
    }
    expect(
      describeConversionMove(
        { toState: 'locked', reason: null },
        { direction: 'burn' }
      )?.description
    ).toContain('ACUSD')
  })

  it('gives each move the state a customer is shown, never the one kept', () => {
    for (const direction of CONVERSION_DIRECTIONS) {
      for (const state of CONVERSION_STATES) {
        const described = describeConversionMove(
          { toState: state, reason: null },
          { direction }
        )
        expect(CONVERSION_DISPLAY_STATES, state).toContain(described!.state)
        expect(described!.state).toBe(conversionDisplayState(state))
      }
    }
  })

  it('shows a submitted conversion as under way, never as done', () => {
    expect(
      describeConversionMove(
        { toState: 'submitted', reason: null },
        { direction: 'mint' }
      )?.tone
    ).toBe('current')
  })

  it('speaks of a sending in the past once the conversion ended', () => {
    for (const direction of CONVERSION_DIRECTIONS) {
      const live = describeConversionMove(
        { toState: 'submitted', reason: null },
        { direction }
      )
      expect(live?.description).toMatch(/on its way|being taken/)
      const ended = describeConversionMove(
        { toState: 'submitted', reason: null },
        { direction, ended: true }
      )
      expect(ended?.title).toBe('Sent to the issuer')
      expect(ended?.description).not.toMatch(/on its way|being taken|pending/)
    }
  })

  it('puts a reason in words, and says the money is back', () => {
    const failed = describeConversionMove(
      { toState: 'failed', reason: CONVERSION_REASONS.chain_failed },
      { direction: 'mint' }
    )
    expect(failed).toMatchObject({ tone: 'failed' })
    expect(failed?.description).toContain('did not complete on chain')
    expect(failed?.description).toContain('back in your balance')
    expect(failed?.description).not.toContain('CHAIN_FAILED')
    for (const code of Object.values(CONVERSION_REASONS)) {
      expect(isReasonCode(code)).toBe(true)
      expect(conversionReasonCopy(code)).not.toContain(code)
    }
    expect(conversionReasonCopy('PROVIDER_UNKNOWN')).toBe(
      'The conversion could not be completed.'
    )
    expect(conversionReasonCopy(null)).toBeNull()
  })
})

describe('sizes and assets', () => {
  it('takes one dollar to one hundred thousand dollars', () => {
    expect(checkConversionSize(MIN_CONVERSION_CENTS - 1n)).toBe('below_minimum')
    expect(checkConversionSize(MIN_CONVERSION_CENTS)).toBe('ok')
    expect(checkConversionSize(MAX_CONVERSION_CENTS)).toBe('ok')
    expect(checkConversionSize(MAX_CONVERSION_CENTS + 1n)).toBe('above_maximum')
  })

  it('takes dollars for a mint and ACUSD for a burn', () => {
    expect(conversionAssets('mint')).toEqual({ from: 'USD', to: 'ACUSD' })
    expect(conversionAssets('burn')).toEqual({ from: 'ACUSD', to: 'USD' })
  })
})

describe('conversionReasonFromProvider', () => {
  it('keeps a reason of ours, and books anything else under the fallback', () => {
    expect(
      conversionReasonFromProvider('ISSUER_REJECTED', 'CHAIN_FAILED')
    ).toEqual({ code: 'ISSUER_REJECTED', providerReason: null })
    expect(
      conversionReasonFromProvider('R-17 price limit', 'CHAIN_FAILED')
    ).toEqual({ code: 'CHAIN_FAILED', providerReason: 'R-17 price limit' })
    expect(conversionReasonFromProvider(null, 'CHAIN_FAILED')).toEqual({
      code: 'CHAIN_FAILED',
      providerReason: null,
    })
  })
})

describe('the conversion button', () => {
  const ready: ConversionButtonFacts = {
    direction: 'mint',
    mayConvert: true,
    loadFailed: false,
    loaded: true,
    cents: 50_00n,
    available: 100_00n,
    submitting: false,
  }

  /** The rules, written out a second way, for the whole matrix. */
  function expected(facts: ConversionButtonFacts): ConversionButtonState {
    if (facts.submitting) return 'submitting'
    if (facts.mayConvert === null) return 'checking'
    if (facts.mayConvert === false) return 'not_eligible'
    if (facts.loadFailed) return 'load_failed'
    if (!facts.loaded || facts.available === null) return 'loading'
    if (facts.cents === null || facts.cents <= 0n) return 'enter_amount'
    if (facts.cents < MIN_CONVERSION_CENTS) return 'below_minimum'
    if (facts.cents > MAX_CONVERSION_CENTS) return 'above_maximum'
    return facts.cents > facts.available ? 'insufficient_funds' : 'ready'
  }

  const combinations: ConversionButtonFacts[] = []
  for (const direction of CONVERSION_DIRECTIONS)
    for (const mayConvert of [true, false, null])
      for (const loadFailed of [true, false])
        for (const loaded of [true, false])
          for (const cents of [
            null,
            0n,
            99n,
            1_00n,
            50_00n,
            100_00n,
            100_000_01n,
          ])
            for (const available of [null, 0n, 50_00n, 100_00n])
              for (const submitting of [true, false])
                combinations.push({
                  direction,
                  mayConvert,
                  loadFailed,
                  loaded,
                  cents,
                  available,
                  submitting,
                })

  it('gives every combination of the facts the state the rules give it', () => {
    expect(combinations.length).toBe(2 * 3 * 2 * 2 * 7 * 4 * 2)
    for (const facts of combinations) {
      expect(
        conversionButtonState(facts),
        JSON.stringify(facts, (_, v) =>
          typeof v === 'bigint' ? v.toString() : v
        )
      ).toBe(expected(facts))
    }
    const reached = new Set(combinations.map(conversionButtonState))
    expect([...reached].sort()).toEqual([...CONVERSION_BUTTON_STATES].sort())
  })

  it('is ready only when nothing stands in the way', () => {
    expect(conversionButtonState(ready)).toBe('ready')
    expect(conversionButtonState({ ...ready, cents: 100_00n })).toBe('ready')
    expect(conversionButtonState({ ...ready, cents: 100_01n })).toBe(
      'insufficient_funds'
    )
  })

  it('can be pressed in one state only, and says why not in every other', () => {
    for (const state of CONVERSION_BUTTON_STATES) {
      const view = conversionButtonView(state, { direction: 'mint' })
      expect(view.disabled).toBe(state !== 'ready')
      expect(view.reason === null).toBe(state === 'ready')
      expect(view.label).toBeTruthy()
    }
  })

  it('says a failed load is not a wait', () => {
    expect(
      conversionButtonView('load_failed', { direction: 'mint' }).reason
    ).toBe('Your balance did not load.')
  })

  it('names the asset that is short, and the reason of the rules', () => {
    expect(
      conversionButtonView('insufficient_funds', { direction: 'burn' }).reason
    ).toBe('You do not have enough ACUSD for this.')
    expect(
      conversionButtonView('not_eligible', {
        direction: 'mint',
        ineligibleMessage: 'Verify your identity first.',
      }).reason
    ).toBe('Verify your identity first.')
    expect(
      conversionButtonView('below_minimum', { direction: 'mint' }).reason
    ).toBe('The smallest conversion is $1.00.')
  })
})

it('keeps the states in the order of the flow', () => {
  const order: ConversionState[] = [
    'locked',
    'submitted',
    'confirmed',
    'failed',
  ]
  expect([...CONVERSION_STATES]).toEqual(order)
})

describe('conversionPollDelayMs', () => {
  it('asks quickly at first, then once a minute', () => {
    expect([1, 2, 3, 9, 10, 50].map(conversionPollDelayMs)).toEqual([
      2_000, 2_000, 3_000, 45_000, 60_000, 60_000,
    ])
    expect(() => conversionPollDelayMs(0)).toThrow(RangeError)
  })
})
