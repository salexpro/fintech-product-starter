import { describe, expect, it } from 'vitest'

import { isReasonCode } from '../shared/reason-code'
import { InvalidTransitionError } from '../shared/state-machine'
import {
  isOrderFinal,
  isOrderState,
  ORDER_DISPLAY_LABELS,
  ORDER_DISPLAY_STATES,
  ORDER_ERROR_CODES,
  ORDER_GROUPS,
  ORDER_REASONS,
  ORDER_STATES,
  ORDER_STATES_AT_BROKER,
  orderDisplayState,
  orderGroupOf,
  orderMachine,
  orderReasonCopy,
  orderReasonFromProvider,
  orderStatesIn,
  type OrderState,
} from './order'

const allowed: [OrderState, OrderState][] = [
  ['created', 'submitted'],
  ['created', 'rejected'],
  ['submitted', 'partially_filled'],
  ['submitted', 'filled'],
  ['submitted', 'cancelled'],
  ['submitted', 'rejected'],
  ['submitted', 'expired'],
  ['partially_filled', 'partially_filled'],
  ['partially_filled', 'filled'],
  ['partially_filled', 'cancelled'],
  ['partially_filled', 'expired'],
]

describe('orderMachine', () => {
  it('starts at created and ends in four states', () => {
    expect(orderMachine.initial).toBe('created')
    expect([...orderMachine.terminal].sort()).toEqual([
      'cancelled',
      'expired',
      'filled',
      'rejected',
    ])
  })

  it('allows exactly the moves an order can make', () => {
    const key = ([from, to]: [string, string]) => `${from} -> ${to}`
    const declared = new Set(allowed.map(key))
    for (const from of ORDER_STATES) {
      for (const to of ORDER_STATES) {
        expect(orderMachine.canTransition(from, to), key([from, to])).toBe(
          declared.has(key([from, to]))
        )
      }
    }
  })

  it('never lets an order leave a final state', () => {
    for (const from of orderMachine.terminal) {
      expect(orderMachine.next(from)).toEqual([])
      for (const to of ORDER_STATES) {
        expect(() => orderMachine.assertTransition(from, to)).toThrow(
          InvalidTransitionError
        )
      }
    }
  })

  it('does not fill an order that never reached the broker', () => {
    expect(orderMachine.canTransition('created', 'filled')).toBe(false)
    expect(orderMachine.canTransition('created', 'partially_filled')).toBe(
      false
    )
  })

  it('does not reject an order that has already filled in part', () => {
    expect(orderMachine.canTransition('partially_filled', 'rejected')).toBe(
      false
    )
  })

  it('knows a state from any other value', () => {
    for (const state of ORDER_STATES) expect(isOrderState(state)).toBe(true)
    for (const other of ['open', 'done', '', null, 3]) {
      expect(isOrderState(other)).toBe(false)
    }
  })

  it('says which states are final', () => {
    expect(ORDER_STATES.filter(isOrderFinal)).toEqual([
      'filled',
      'cancelled',
      'rejected',
      'expired',
    ])
  })
})

describe('orderGroupOf', () => {
  it('puts every state in one of three groups', () => {
    expect(Object.fromEntries(ORDER_STATES.map((s) => [s, orderGroupOf(s)])))
      .toMatchInlineSnapshot(`
        {
          "cancelled": "closed",
          "created": "open",
          "expired": "closed",
          "filled": "done",
          "partially_filled": "open",
          "rejected": "closed",
          "submitted": "open",
        }
      `)
  })

  it('calls a state open exactly when the order can still change', () => {
    for (const state of ORDER_STATES) {
      expect(orderGroupOf(state) === 'open').toBe(!isOrderFinal(state))
    }
  })

  it('lists the states of a group, and every state in one group only', () => {
    expect(orderStatesIn('open')).toEqual([
      'created',
      'submitted',
      'partially_filled',
    ])
    expect(orderStatesIn('done')).toEqual(['filled'])
    expect(orderStatesIn('closed')).toEqual([
      'cancelled',
      'rejected',
      'expired',
    ])
    expect(ORDER_GROUPS.flatMap(orderStatesIn).sort()).toEqual(
      [...ORDER_STATES].sort()
    )
  })

  it('asks the broker only about orders it holds', () => {
    expect(ORDER_STATES_AT_BROKER).toEqual(['submitted', 'partially_filled'])
    for (const state of ORDER_STATES_AT_BROKER) {
      expect(orderGroupOf(state)).toBe('open')
    }
  })
})

describe('orderDisplayState', () => {
  const shown = (state: OrderState, cancelRequested = false) =>
    orderDisplayState({ state, cancelRequested })

  it('calls an order open until a fill has been posted', () => {
    expect(shown('created')).toBe('open')
    expect(shown('submitted')).toBe('open')
  })

  it('shows a partial fill as partly filled, never as filled', () => {
    expect(shown('partially_filled')).toBe('partially_filled')
  })

  it('says cancelling while a cancel is asked for and not confirmed', () => {
    expect(shown('created', true)).toBe('cancelling')
    expect(shown('submitted', true)).toBe('cancelling')
    expect(shown('partially_filled', true)).toBe('cancelling')
  })

  it('shows a final state as it is, whatever was asked', () => {
    for (const state of [
      'filled',
      'cancelled',
      'rejected',
      'expired',
    ] as const) {
      expect(shown(state)).toBe(state)
      // A fill that beat the cancel is a fill
      expect(shown(state, true)).toBe(state)
    }
  })

  it('has a label for every value, and maps every state to one', () => {
    for (const state of ORDER_STATES) {
      for (const cancelRequested of [true, false]) {
        const display = shown(state, cancelRequested)
        expect(ORDER_DISPLAY_STATES).toContain(display)
        expect(ORDER_DISPLAY_LABELS[display]).toMatch(/^[A-Z]/)
      }
    }
    expect(Object.keys(ORDER_DISPLAY_LABELS).sort()).toEqual(
      [...ORDER_DISPLAY_STATES].sort()
    )
  })
})

describe('orderReasonFromProvider', () => {
  it('keeps a reason of ours, and books anything else under the fallback', () => {
    expect(orderReasonFromProvider('PRICE_MOVED', 'BROKER_REJECTED')).toEqual({
      code: 'PRICE_MOVED',
      providerReason: null,
    })
    expect(orderReasonFromProvider(null, 'BROKER_REJECTED')).toEqual({
      code: 'BROKER_REJECTED',
      providerReason: null,
    })
    for (const raw of [
      'R-17 price limit',
      'PROVIDER_REJECTED',
      'toString',
      '',
    ]) {
      expect(orderReasonFromProvider(raw, 'BROKER_REJECTED')).toEqual({
        code: 'BROKER_REJECTED',
        providerReason: raw === '' ? null : raw,
      })
    }
    // A cancel nobody asked for may have no reason of ours at all
    expect(orderReasonFromProvider('R-17 price limit', null)).toEqual({
      code: null,
      providerReason: 'R-17 price limit',
    })
  })

  it('keeps no more of the text than fits a note', () => {
    const long = 'x'.repeat(1_000)
    expect(
      orderReasonFromProvider(long, 'BROKER_REJECTED').providerReason
    ).toHaveLength(200)
  })
})

describe('order reasons and error codes', () => {
  it('are reason codes', () => {
    for (const reason of Object.values(ORDER_REASONS)) {
      expect(isReasonCode(reason)).toBe(true)
    }
    for (const code of Object.values(ORDER_ERROR_CODES)) {
      expect(code).toMatch(/^ORDER_[A-Z_]+$/)
    }
  })

  it('never say nothing filled of an order that filled in part', () => {
    expect(orderReasonCopy('TIME_EXPIRED')).toBe(
      'The order reached the end of its time without filling.'
    )
    expect(orderReasonCopy('TIME_EXPIRED', { filled: true })).toBe(
      'The order reached the end of its time. The part that filled stands, and the rest did not fill.'
    )
    expect(orderReasonCopy('MARKET_TIME_ENDED')).toBe(
      'The order did not fill within 15 minutes, so it was cancelled.'
    )
    expect(orderReasonCopy('MARKET_TIME_ENDED', { filled: true })).toBe(
      'The order was still open 15 minutes after it was placed, so the rest of it was cancelled.'
    )
    expect(orderReasonCopy('CANCELLED_BY_CUSTOMER', { filled: true })).toBe(
      'You cancelled this order after part of it filled.'
    )
    for (const reason of Object.values(ORDER_REASONS)) {
      expect(orderReasonCopy(reason, { filled: true })).not.toMatch(
        /without filling|nothing filled/
      )
    }
  })

  it('never say an order that went to the broker was not placed', () => {
    // A move the broker refused is shown under "Order placed"
    for (const reason of Object.values(ORDER_REASONS)) {
      expect(orderReasonCopy(reason)).not.toMatch(/not placed/)
    }
  })

  it('have a sentence each, and a fallback for a code of a provider', () => {
    for (const reason of Object.values(ORDER_REASONS)) {
      expect(orderReasonCopy(reason)).toMatch(/\.$/)
    }
    expect(orderReasonCopy(null)).toBeNull()
    const fallback = orderReasonCopy('PROVIDER_REJECTED')
    expect(fallback).toBe('The order could not be completed.')
    // An own key of Object is not a reason
    expect(orderReasonCopy('toString')).toBe(fallback)
  })
})
