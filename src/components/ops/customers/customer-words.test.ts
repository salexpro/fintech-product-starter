import { describe, expect, it } from 'vitest'

import { ACTIONS } from '~domain/eligibility/capabilities'

import {
  accountApproval,
  customerLabel,
  freezeWords,
  mayDo,
  standingOf,
} from './customer-words'
import { customerFor, NO_AUTHENTICATOR } from './test-customer'

const closed = (label: string) =>
  ({ allowed: false, reason: 'IDENTITY_NOT_VERIFIED', label }) as const
const open = { allowed: true } as const

describe('mayDo', () => {
  it('says what is open, and then why the rest is not', () => {
    const all = { deposit: open, withdraw: open, trade: open, convert: open }
    expect(mayDo(all)).toBe('They can deposit, withdraw, trade and convert.')
    expect(mayDo(NO_AUTHENTICATOR.capabilities)).toBe(
      'They can deposit, trade and convert. They cannot withdraw: no authenticator app is set up.'
    )
    expect(
      mayDo({
        ...all,
        trade: closed('The market is shut'),
        deposit: closed('No bank'),
      })
    ).toBe(
      'They can withdraw and convert. They cannot deposit: no bank. They cannot trade: the market is shut.'
    )
  })

  it('says one reason once, when it closes everything', () => {
    const none = Object.fromEntries(
      ACTIONS.map((action) => [action, closed('Not verified yet')])
    ) as Parameters<typeof mayDo>[0]
    expect(mayDo(none)).toBe('They can move nothing: not verified yet.')
  })
})

describe('standingOf', () => {
  it('says who froze it, when and why, and what is left to the customer', () => {
    expect(standingOf(customerFor([], { status: 'restricted' }))).toMatch(
      /^Frozen by Riley Chen on Mar 2, 2026, .+\. The customer says it was not them\. They can look at everything and move nothing\.$/
    )
  })

  it('has words for a freeze that nobody on staff made, and one without a record', () => {
    const { frozen } = customerFor([], { status: 'restricted' })
    const customer = (patch: Partial<NonNullable<typeof frozen>> | null) =>
      customerFor([], {
        status: 'restricted',
        frozen: patch && { ...frozen!, ...patch },
      })
    expect(standingOf(customer({ by: null, reasonLabel: null }))).toMatch(
      /^Frozen by the platform on .+\. They can look at everything/
    )
    expect(standingOf(customer(null))).toBe(
      'The account is frozen. They can look at everything and move nothing.'
    )
  })

  it('goes by what they may do while the account is open, and is short once it is closed', () => {
    expect(standingOf(customerFor([]))).toBe(
      'They can deposit, withdraw, trade and convert.'
    )
    expect(standingOf(customerFor([], { status: 'closed' }))).toMatch(
      /^The account is closed, and it stays closed\./
    )
  })
})

describe('freezeWords', () => {
  it.each([
    [[], 'Nothing is under way.'],
    [['stops'], 'One thing under way stops.'],
    [
      ['stops', 'left', 'stops'],
      '2 things under way stop. One has left and cannot be called back.',
    ],
    [
      ['left', 'left', 'unknown'],
      'One may have left already: ask the provider. 2 have left and cannot be called back.',
    ],
    [['stays'], 'One ends in the account and stays there.'],
    [
      ['unknown', 'stays', 'unknown', 'stays'],
      '2 may have left already: ask the provider. 2 end in the account and stay there.',
    ],
  ] as const)('for %j it is: %s', (effects, words) => {
    expect(freezeWords(effects)).toBe(words)
  })
})

describe('what a code is for', () => {
  const customer = customerFor([])

  it('names the customer so that two of one name cannot be mixed up, and says why', () => {
    expect(accountApproval('Freeze an account', customer, 'A reason')).toEqual({
      title: 'Freeze an account',
      facts: [
        { label: 'Customer', value: 'Jordan Reyes' },
        { label: 'Email', value: 'jordan.reyes@example.org' },
        { label: 'Why', value: 'A reason' },
      ],
    })
  })

  it('falls back to the address and the id, and says neither twice', () => {
    const unnamed = { ...customer, name: null }
    expect(accountApproval('Freeze', unnamed, 'A reason').facts).toEqual([
      { label: 'Customer', value: 'jordan.reyes@example.org' },
      { label: 'Why', value: 'A reason' },
    ])
    expect(customerLabel({ ...unnamed, email: null })).toBe(customer.id)
  })
})
