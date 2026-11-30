import { describe, expect, it } from 'vitest'

import {
  EMPLOYMENT_STATUS_LABELS,
  EMPLOYMENT_STATUSES,
  EXPECTED_ACTIVITY,
  EXPECTED_ACTIVITY_LABELS,
  INFO_REQUEST_COPY,
  INFO_REQUEST_FIELD,
  INFO_REQUESTS,
  isInfoRequest,
  isInfoRequestMet,
  missingAnswers,
  onboardingAnswersSchema,
  onboardingDraftSchema,
  RESIDENCE_COUNTRIES,
  RESIDENCE_COUNTRY_LABELS,
  SOURCE_OF_FUNDS_LABELS,
  SOURCES_OF_FUNDS,
  toAnswers,
  toDraftAnswers,
} from './answers'

const complete = {
  residenceCountry: 'PT',
  employmentStatus: 'employed',
  sourceOfFunds: 'salary',
  politicallyExposed: false,
} as const

describe('the lists a person chooses from', () => {
  it.each([
    ['countries', RESIDENCE_COUNTRIES, RESIDENCE_COUNTRY_LABELS],
    ['employment statuses', EMPLOYMENT_STATUSES, EMPLOYMENT_STATUS_LABELS],
    ['sources of funds', SOURCES_OF_FUNDS, SOURCE_OF_FUNDS_LABELS],
    ['amounts of activity', EXPECTED_ACTIVITY, EXPECTED_ACTIVITY_LABELS],
  ] as const)('%s: every choice once, each with a label', (_, list, labels) => {
    expect(list.length).toBeGreaterThan(1)
    expect(new Set(list).size).toBe(list.length)
    expect(Object.keys(labels).sort()).toEqual([...list].sort())
    for (const label of Object.values(labels)) {
      expect(label).not.toBe('')
    }
  })

  it('keep a choice short and plain, so it fits a CHECK in the database', () => {
    for (const value of [
      ...RESIDENCE_COUNTRIES,
      ...EMPLOYMENT_STATUSES,
      ...SOURCES_OF_FUNDS,
      ...EXPECTED_ACTIVITY,
    ]) {
      expect(value).toMatch(/^[A-Za-z0-9_]{2,32}$/)
    }
  })
})

describe('onboardingAnswersSchema', () => {
  it('takes a complete set of choices', () => {
    expect(onboardingAnswersSchema.parse(complete)).toEqual(complete)
  })

  it('takes the extra answer, or none, or null', () => {
    for (const expectedActivity of ['under_1000', null, undefined] as const) {
      expect(
        onboardingAnswersSchema.safeParse({ ...complete, expectedActivity })
          .success
      ).toBe(true)
    }
  })

  it.each([
    ['residenceCountry', 'Choose the country you live in'],
    ['employmentStatus', 'Choose your employment status'],
    ['sourceOfFunds', 'Choose the main source of your money'],
    ['politicallyExposed', 'Choose yes or no'],
  ] as const)('says what is missing for %s', (field, message) => {
    const result = onboardingAnswersSchema.safeParse({
      ...complete,
      [field]: undefined,
    })
    expect(result.success).toBe(false)
    expect(result.error!.issues).toEqual([
      expect.objectContaining({ path: [field], message }),
    ])
  })

  it('refuses anything that is not on a list', () => {
    for (const patch of [
      { residenceCountry: 'Atlantis' },
      { residenceCountry: 'pt' },
      { employmentStatus: 'astronaut' },
      { sourceOfFunds: 'a long story about my money' },
      { politicallyExposed: 'no' },
      { expectedActivity: '5000' },
    ]) {
      expect(
        onboardingAnswersSchema.safeParse({ ...complete, ...patch }).success
      ).toBe(false)
    }
  })

  it('drops a field it does not know, so free text cannot ride along', () => {
    expect(
      onboardingAnswersSchema.parse({
        ...complete,
        fullName: 'Someone Real',
        notes: 'anything',
      })
    ).toEqual(complete)
  })
})

describe('toAnswers', () => {
  it('stores a missing extra answer as null', () => {
    expect(toAnswers(onboardingAnswersSchema.parse(complete))).toEqual({
      ...complete,
      expectedActivity: null,
    })
  })

  it('keeps the extra answer when it was given', () => {
    expect(
      toAnswers(
        onboardingAnswersSchema.parse({
          ...complete,
          expectedActivity: 'over_10000',
        })
      ).expectedActivity
    ).toBe('over_10000')
  })
})

describe('a draft', () => {
  const empty = {
    residenceCountry: null,
    employmentStatus: null,
    sourceOfFunds: null,
    politicallyExposed: null,
    expectedActivity: null,
  }

  it('takes any part of the answers, and stores the rest as null', () => {
    expect(toDraftAnswers(onboardingDraftSchema.parse({}))).toEqual(empty)
    expect(
      toDraftAnswers(
        onboardingDraftSchema.parse({
          residenceCountry: 'PT',
          politicallyExposed: false,
          sourceOfFunds: null,
        })
      )
    ).toEqual({ ...empty, residenceCountry: 'PT', politicallyExposed: false })
  })

  it('still refuses anything that is not on a list, and drops free text', () => {
    for (const patch of [
      { residenceCountry: 'Atlantis' },
      { politicallyExposed: 'no' },
      { expectedActivity: '5000' },
    ]) {
      expect(onboardingDraftSchema.safeParse(patch).success).toBe(false)
    }
    expect(onboardingDraftSchema.parse({ notes: 'anything' })).toEqual({})
  })

  it('names what a sending still needs, with the words of the full form', () => {
    expect(missingAnswers({ ...complete, expectedActivity: null })).toEqual([])
    expect(
      missingAnswers({ ...empty, residenceCountry: 'PT' }).sort((a, b) =>
        a.path.localeCompare(b.path)
      )
    ).toEqual([
      { path: 'employmentStatus', message: 'Choose your employment status' },
      { path: 'politicallyExposed', message: 'Choose yes or no' },
      {
        path: 'sourceOfFunds',
        message: 'Choose the main source of your money',
      },
    ])
  })
})

describe('the one more thing a check can ask for', () => {
  it('names the answer that settles each request, and the question to ask', () => {
    for (const request of INFO_REQUESTS) {
      expect(INFO_REQUEST_FIELD[request]).toBe('expectedActivity')
      expect(INFO_REQUEST_COPY[request].question).toMatch(/\?$/)
      expect(INFO_REQUEST_COPY[request].hint).toMatch(/\.$/)
      // Shown under the field, like the form's own messages
      expect(INFO_REQUEST_COPY[request].missing).toMatch(/^[A-Z][^.]+$/)
    }
  })

  it('tells a request from any other value', () => {
    expect(isInfoRequest('expected_activity')).toBe(true)
    for (const value of ['expectedActivity', '', null, 1]) {
      expect(isInfoRequest(value)).toBe(false)
    }
  })

  it('is met once the answer is there, and always when nothing was asked', () => {
    expect(isInfoRequestMet({ expectedActivity: null }, null)).toBe(true)
    expect(
      isInfoRequestMet({ expectedActivity: null }, 'expected_activity')
    ).toBe(false)
    expect(
      isInfoRequestMet({ expectedActivity: 'under_1000' }, 'expected_activity')
    ).toBe(true)
  })
})
