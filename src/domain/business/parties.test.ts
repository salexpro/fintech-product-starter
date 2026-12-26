import { describe, expect, it } from 'vitest'

import {
  businessDetailsSchema,
  businessDraftSchema,
  formatShare,
  personInputSchema,
  type ApplicantInput,
  type Party,
  type PersonInput,
} from './details'
import {
  isBeneficialOwner,
  ownershipProblems,
  partyChanges,
  replacedCompanies,
  reviewFlags,
  toParties,
} from './parties'

const THRESHOLD = 2_500

const party = (patch: Partial<Party> = {}): Party => ({
  name: 'Marta Sol',
  country: 'PT',
  shareBps: 0,
  control: null,
  isDirector: false,
  isSeniorManager: false,
  isApplicant: false,
  authority: null,
  politicallyExposed: false,
  throughCompany: false,
  ...patch,
})
const applicant = (patch: Partial<Party> = {}) =>
  party({
    name: 'Dana Ortiz',
    isApplicant: true,
    isDirector: true,
    authority: 'director',
    ...patch,
  })

const applicantInput: ApplicantInput = {
  country: 'PT',
  authority: 'director',
  shareBps: 6_000,
  control: null,
  isSeniorManager: false,
  politicallyExposed: false,
  throughCompany: false,
}
const personInput: PersonInput = {
  person: 'marta_sol',
  isDirector: false,
  shareBps: 4_000,
  control: null,
  isSeniorManager: false,
  politicallyExposed: false,
  throughCompany: false,
}

describe('who owns a business', () => {
  it.each([
    ['24.99% is below the threshold', { shareBps: 2_499 }, false],
    ['25% is an owner', { shareBps: 2_500 }, true],
    ['control without a share is an owner', { control: 'voting_rights' }, true],
    ['a director alone is not', { isDirector: true }, false],
  ] as const)('%s', (_, patch, owner) => {
    expect(isBeneficialOwner(party(patch), THRESHOLD)).toBe(owner)
  })
})

describe('ownershipProblems', () => {
  const problems = (
    parties: Party[],
    noOwnerReason: 'spread_out' | null = null
  ) => ownershipProblems({ parties, noOwnerReason, thresholdBps: THRESHOLD })

  it('takes shares that add up to all of it, and not one hundredth more', () => {
    expect(
      problems([applicant({ shareBps: 6_000 }), party({ shareBps: 4_000 })])
    ).toEqual([])
    expect(
      problems([applicant({ shareBps: 6_000 }), party({ shareBps: 4_001 })])
    ).toEqual([
      {
        path: 'people',
        message: 'The shares add up to 100.01%. They cannot pass 100%.',
      },
    ])
  })

  it('asks for a reason when nobody owns enough or has control', () => {
    const small = [applicant({ shareBps: 2_499 }), party({ shareBps: 1_000 })]
    expect(problems(small)).toEqual([
      expect.objectContaining({ path: 'noOwnerReason' }),
    ])
    expect(problems([small[0], party({ control: 'appoints_board' })])).toEqual(
      []
    )
  })

  it('asks for a senior manager next to the reason', () => {
    expect(problems([applicant()], 'spread_out')).toEqual([
      expect.objectContaining({
        path: 'people',
        message: expect.stringMatching(/senior manager/),
      }),
    ])
    expect(
      problems([applicant({ isSeniorManager: true })], 'spread_out')
    ).toEqual([])
  })
})

describe('reviewFlags', () => {
  const flags = (
    parties: Party[],
    earlier: Parameters<typeof reviewFlags>[0]['earlier'] = []
  ) =>
    reviewFlags({
      parties,
      thresholdBps: THRESHOLD,
      earlier,
      companyReplaced: false,
    })
  const whole = [applicant({ shareBps: 6_000 }), party({ shareBps: 4_000 })]

  it('has none for a business whose owners are all named', () => {
    expect(flags(whole)).toEqual([])
  })

  it('marks a missing share only when it could hide an owner', () => {
    expect(flags([applicant({ shareBps: 7_501 })])).toEqual([])
    expect(flags([applicant({ shareBps: 7_500 })])).toEqual([
      'UNDECLARED_SHARE',
    ])
  })

  it.each([
    ['OWNED_THROUGH_COMPANY', { throughCompany: true }],
    ['APPLICANT_NOT_DIRECTOR', { isDirector: false, authority: 'employee' }],
    ['DECLARED_EXPOSED', { politicallyExposed: true }],
  ] as const)('marks %s', (flag, patch) => {
    expect(flags([{ ...whole[0], ...patch }, whole[1]])).toEqual([flag])
  })

  it('marks a business with no owner named', () => {
    expect(flags([applicant({ isSeniorManager: true })])).toEqual([
      'UNDECLARED_SHARE',
      'NO_OWNER_NAMED',
    ])
  })

  it('marks someone taken off after a check that was not clear, and nobody else', () => {
    const otto = {
      name: 'Otto Lind',
      country: 'DE',
      isApplicant: false,
    } as const
    expect(flags(whole, [{ ...otto, outcome: 'refer' }])).toEqual([
      'REMOVED_AFTER_CHECK',
    ])
    expect(flags(whole, [{ ...otto, outcome: 'failed' }])).toEqual([
      'REMOVED_AFTER_CHECK',
    ])
    expect(flags(whole, [{ ...otto, outcome: 'clear' }])).toEqual([])
    expect(
      flags(
        [...whole, party({ ...otto, isDirector: true })],
        [{ ...otto, outcome: 'failed' }]
      )
    ).toEqual([])
  })
})

describe('an applicant who corrects their country', () => {
  const [before, after] = [applicant(), applicant({ country: 'DE' })]

  it('stays the same person, with the country as what changed', () => {
    expect(partyChanges([before], [after])).toEqual([
      { name: 'Dana Ortiz', change: 'changed', fields: ['country'] },
    ])
  })

  it('was not taken off the list', () => {
    expect(
      reviewFlags({
        parties: [{ ...after, shareBps: 10_000 }],
        thresholdBps: THRESHOLD,
        earlier: [{ ...before, outcome: 'refer' }],
        companyReplaced: false,
      })
    ).toEqual([])
  })
})

describe('replacedCompanies', () => {
  const failed = { registrationNumber: 'A', outcome: 'failed' } as const
  const referred = { registrationNumber: 'A', outcome: 'refer' } as const
  const clear = { registrationNumber: 'B', outcome: 'clear' } as const

  it('are those named before and not now, whose check was not clear', () => {
    expect(replacedCompanies([failed, clear], 'C')).toEqual([failed])
    expect(replacedCompanies([failed], 'A')).toEqual([])
  })

  it('are each there once, as last found', () => {
    expect(replacedCompanies([failed, referred], 'B')).toEqual([referred])
  })

  it('raise a flag of their own', () => {
    expect(
      reviewFlags({
        parties: [applicant({ shareBps: 10_000 })],
        thresholdBps: THRESHOLD,
        earlier: [],
        companyReplaced: true,
      })
    ).toEqual(['COMPANY_REPLACED'])
  })
})

describe('partyChanges', () => {
  it('names who was added, taken off or changed', () => {
    const ivo = party({ name: 'Ivo Lund', shareBps: 1_000 })
    expect(
      partyChanges(
        [applicant({ shareBps: 6_000 }), party({ shareBps: 4_000 })],
        [applicant({ shareBps: 9_000 }), ivo]
      )
    ).toEqual([
      { name: 'Dana Ortiz', change: 'changed', fields: ['shareBps'] },
      { name: 'Ivo Lund', change: 'added', fields: [] },
      { name: 'Marta Sol', change: 'removed', fields: [] },
    ])
    expect(partyChanges([ivo], [{ ...ivo }])).toEqual([])
  })
})

describe('toParties', () => {
  it('puts the applicant first under their own name, and the rest by the register', () => {
    expect(
      toParties(
        { applicant: applicantInput, people: [personInput] },
        'Visitor 4821'
      )
    ).toEqual([
      applicant({ name: 'Visitor 4821', shareBps: 6_000 }),
      party({ shareBps: 4_000 }),
    ])
  })

  it('reads "through a company" only with a share', () => {
    const [found] = toParties(
      {
        applicant: null,
        people: [
          {
            ...personInput,
            shareBps: 0,
            isDirector: true,
            throughCompany: true,
          },
        ],
      },
      'x'
    )
    expect(found.throughCompany).toBe(false)
  })
})

describe('what a form sends', () => {
  it('needs a share, control or a role for each person', () => {
    const nothing = { ...personInput, shareBps: 0 }
    expect(personInputSchema.safeParse(nothing).success).toBe(false)
    for (const patch of [
      { shareBps: 1 },
      { control: 'other_means' },
      { isDirector: true },
      { isSeniorManager: true },
    ]) {
      expect(
        personInputSchema.safeParse({ ...nothing, ...patch }).success
      ).toBe(true)
    }
  })

  it('takes whole hundredths of a percent, from none to all', () => {
    for (const shareBps of [-1, 10_001, 24.5, '2500']) {
      expect(
        personInputSchema.safeParse({ ...personInput, shareBps }).success
      ).toBe(false)
    }
  })

  it('lists a person once', () => {
    const twice = {
      company: 'example_bakery',
      applicant: applicantInput,
      people: [personInput, personInput],
    }
    expect(businessDetailsSchema.safeParse(twice).success).toBe(false)
    expect(businessDraftSchema.safeParse(twice).success).toBe(false)
  })

  it('takes a draft with nothing in it, and a sending only whole', () => {
    expect(businessDraftSchema.safeParse({}).success).toBe(true)
    expect(businessDetailsSchema.safeParse({ people: [] }).success).toBe(false)
  })
})

describe('formatShare', () => {
  it.each([
    [0, '0%'],
    [2_499, '24.99%'],
    [2_500, '25%'],
    [2_505, '25.05%'],
    [10_000, '100%'],
  ])('%i is %s', (bps, text) => {
    expect(formatShare(bps)).toBe(text)
  })
})
