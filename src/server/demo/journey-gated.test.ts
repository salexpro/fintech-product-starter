import { describe, expect, it } from 'vitest'

import { scanJourneyGates } from '~test/support/journey-gates'

import { DEMO_JOURNEY_GATED } from './limits'

// DEMO_JOURNEY_GATED is a list, and the API reference reads its
// refusal from it. This reads the same set from the code: every write
// route whose handler reaches a gate that asks needsSameTour.

describe('the ops actions that keep a tour to its browser', () => {
  const { gates, operations } = scanJourneyGates()

  it('are found through the gates that ask the rule, each asked by a route', () => {
    expect([...gates.keys()]).toContain(
      'domain/compliance/gate.ts#holdActionGate'
    )
    expect([...gates.keys()]).toContain(
      'domain/outbox/ops-gate.ts#outboxEventGate'
    )
    for (const [gate, routes] of gates) {
      expect(routes, `no write route reaches ${gate}`).not.toEqual([])
    }
  })

  it('are the ones DEMO_JOURNEY_GATED lists, no more and no fewer', () => {
    expect([...DEMO_JOURNEY_GATED].sort()).toEqual(operations)
  })
})
