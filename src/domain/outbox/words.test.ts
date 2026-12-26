import { describe, expect, it } from 'vitest'

import { INTEGRATION_OUTBOX } from '../integrations/webhooks'
import { TRANSFER_EVENTS } from '../transfers/events'
import { eventTypeWords, hasEventTypeWords } from './words'

// That every type with a handler has words is tested where the handlers are
// registered: src/server/outbox/outbox.integration.test.ts

describe('eventTypeWords', () => {
  it('has words of its own for the events of this folder', () => {
    for (const type of [
      ...Object.values(TRANSFER_EVENTS),
      ...Object.values(INTEGRATION_OUTBOX),
    ]) {
      expect(hasEventTypeWords(type), type).toBe(true)
      expect(eventTypeWords(type)).not.toMatch(/[._]/)
    }
  })

  it('reads a type it does not know as its parts', () => {
    expect(hasEventTypeWords('thing.name_changed')).toBe(false)
    expect(eventTypeWords('thing.name_changed')).toBe('Thing name changed')
    // Not the name of something every object has
    expect(eventTypeWords('constructor')).toBe('Constructor')
  })
})
