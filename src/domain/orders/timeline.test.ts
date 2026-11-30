import { describe, expect, it } from 'vitest'

import { isTimelineTone } from '../shared/timeline'
import { ORDER_DISPLAY_STATES, ORDER_STATES } from './order'
import { describeOrderMove } from './timeline'

const buy = { side: 'buy' } as const
const sell = { side: 'sell' } as const

describe('describeOrderMove', () => {
  it('has words for every state of an order', () => {
    for (const toState of ORDER_STATES) {
      const described = describeOrderMove({ toState, reason: null }, buy)
      expect(described, toState).not.toBeNull()
      expect(described!.title).toMatch(/^[A-Z]/)
      expect(isTimelineTone(described!.tone)).toBe(true)
    }
  })

  it('gives each move the state a customer is shown, never the one kept', () => {
    for (const toState of ORDER_STATES) {
      const described = describeOrderMove({ toState, reason: null }, buy)
      expect(ORDER_DISPLAY_STATES, toState).toContain(described!.state)
    }
    // Created and sent to the broker are one thing to a customer
    expect(
      describeOrderMove({ toState: 'created', reason: null }, buy)
    ).toMatchObject({ state: 'open' })
    expect(
      describeOrderMove({ toState: 'submitted', reason: null }, buy)
    ).toMatchObject({ state: 'open' })
  })

  it('leaves out a move it does not know', () => {
    expect(describeOrderMove({ toState: 'held', reason: null }, buy)).toBeNull()
    expect(describeOrderMove({ toState: '', reason: null }, buy)).toBeNull()
  })

  it('says what was set aside, by side', () => {
    const placed = (order: typeof buy | typeof sell) =>
      describeOrderMove({ toState: 'created', reason: null }, order)
    expect(placed(buy)?.description).toMatch(/dollars/)
    expect(placed(sell)?.description).toMatch(/shares/)
  })

  it('shows an order at the broker as under way, never as done', () => {
    for (const toState of ['submitted', 'partially_filled']) {
      expect(describeOrderMove({ toState, reason: null }, buy)?.tone).toBe(
        'current'
      )
    }
  })

  it('shows only a fill as filled', () => {
    const titles = ORDER_STATES.map(
      (toState) => describeOrderMove({ toState, reason: null }, buy)!.title
    )
    expect(titles.filter((title) => title === 'Filled')).toHaveLength(1)
  })

  it('puts a reason in words and never shows the code', () => {
    const rejected = describeOrderMove(
      { toState: 'rejected', reason: 'PRICE_MOVED' },
      buy
    )
    expect(rejected).toMatchObject({ title: 'Rejected', tone: 'failed' })
    expect(rejected?.description).toMatch(/price moved/)

    const unknown = describeOrderMove(
      { toState: 'rejected', reason: 'PROVIDER_INTERNAL_RULE_7' },
      buy
    )
    expect(unknown?.description).toBe('The order could not be completed.')
    expect(JSON.stringify(unknown)).not.toMatch(/PROVIDER|RULE/)
  })
})
