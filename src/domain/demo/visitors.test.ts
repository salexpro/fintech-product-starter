import { describe, expect, it } from 'vitest'

import {
  DEMO_ERROR_CODES,
  PERSONA_SIGN_IN_FORM_COPY,
  VISITORS_PER_ADDRESS_PER_DAY,
  VISITORS_PER_DAY,
  visitorEmail,
  visitorName,
} from './visitors'

describe('the caps on new customers', () => {
  it('let an address start a few a day, and the demo many more', () => {
    expect(VISITORS_PER_ADDRESS_PER_DAY).toBeGreaterThanOrEqual(2)
    expect(VISITORS_PER_ADDRESS_PER_DAY).toBeLessThanOrEqual(10)
    expect(VISITORS_PER_DAY).toBeGreaterThan(VISITORS_PER_ADDRESS_PER_DAY * 10)
  })

  it('each have a code of their own, as does a persona the demo cannot sign in as', () => {
    expect(Object.values(DEMO_ERROR_CODES)).toEqual([
      'DEMO_VISITOR_LIMIT',
      'DEMO_VISITORS_FULL',
      'DEMO_PERSONA_UNAVAILABLE',
      'DEMO_PERSONA_BUSY',
      'DEMO_PERSONA_SIGN_IN_FORM',
      'DEMO_AUTHENTICATOR_SETUP_UNAVAILABLE',
    ])
  })
})

describe('a visitor', () => {
  it('has a plainly made-up name with four digits', () => {
    expect(visitorName(4821)).toBe('Visitor 4821')
    expect(visitorName(1000)).toBe('Visitor 1000')
    for (const number of [999, 10_000, 48.21, Number.NaN]) {
      expect(() => visitorName(number)).toThrow(RangeError)
    }
  })

  it('has an address under example.org, which can belong to nobody', () => {
    expect(visitorEmail('0f3a9c2b11d4e5f6')).toBe(
      'visitor-0f3a9c2b11d4e5f6@example.org'
    )
    for (const tag of ['short', 'UPPERCASE1', 'with space1', 'a@b.org.uk1']) {
      expect(() => visitorEmail(tag)).toThrow(RangeError)
    }
  })
})

describe('the sign-in form in demo mode', () => {
  it('sends a demo person to the demo page, in one plain sentence each', () => {
    expect(PERSONA_SIGN_IN_FORM_COPY).toMatch(/Open \/demo/)
    expect(PERSONA_SIGN_IN_FORM_COPY).not.toMatch(/[\u2013\u2014]/)
  })
})
