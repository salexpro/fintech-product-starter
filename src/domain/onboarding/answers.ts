import { z } from 'zod'

/**
 * What a person tells us when they apply to have their identity
 * verified.
 *
 * Every answer is a choice from a fixed list. This starter runs as a
 * public demo, and a demo must not collect what its visitors type
 * about themselves. So there is no free text here, no date of birth,
 * no address and no document. The name on the application is the one
 * the person signed in with.
 *
 * A real product asks for much more, and all of it is personal data:
 * it needs a lawful basis, a retention period, encryption and a way to
 * erase it. See docs/flows/onboarding.md.
 */

/** Where the person lives. A short list, as ISO 3166 codes. */
export const RESIDENCE_COUNTRIES = [
  'AU',
  'BR',
  'CA',
  'DE',
  'JP',
  'PT',
  'GB',
  'US',
] as const
export type ResidenceCountry = (typeof RESIDENCE_COUNTRIES)[number]

export const RESIDENCE_COUNTRY_LABELS: Record<ResidenceCountry, string> = {
  AU: 'Australia',
  BR: 'Brazil',
  CA: 'Canada',
  DE: 'Germany',
  JP: 'Japan',
  PT: 'Portugal',
  GB: 'United Kingdom',
  US: 'United States',
}

export const EMPLOYMENT_STATUSES = [
  'employed',
  'self_employed',
  'student',
  'retired',
  'not_working',
] as const
export type EmploymentStatus = (typeof EMPLOYMENT_STATUSES)[number]

export const EMPLOYMENT_STATUS_LABELS: Record<EmploymentStatus, string> = {
  employed: 'Employed',
  self_employed: 'Self-employed',
  student: 'Student',
  retired: 'Retired',
  not_working: 'Not working',
}

/** Where the money the person will bring in comes from. */
export const SOURCES_OF_FUNDS = [
  'salary',
  'savings',
  'business_income',
  'investments',
  'gift_or_inheritance',
] as const
export type SourceOfFunds = (typeof SOURCES_OF_FUNDS)[number]

export const SOURCE_OF_FUNDS_LABELS: Record<SourceOfFunds, string> = {
  salary: 'Salary',
  savings: 'Savings',
  business_income: 'Income from a business',
  investments: 'Investments',
  gift_or_inheritance: 'A gift or an inheritance',
}

/**
 * How much the person expects to move in a month, in dollars. Not on
 * the first form. A check can ask for it afterwards, as the one more
 * thing it needs.
 */
export const EXPECTED_ACTIVITY = [
  'under_1000',
  'from_1000_to_10000',
  'over_10000',
] as const
export type ExpectedActivity = (typeof EXPECTED_ACTIVITY)[number]

export const EXPECTED_ACTIVITY_LABELS: Record<ExpectedActivity, string> = {
  under_1000: 'Less than $1,000',
  from_1000_to_10000: '$1,000 to $10,000',
  over_10000: 'More than $10,000',
}

/** The answers as they are stored and sent back. */
export interface OnboardingAnswers {
  residenceCountry: ResidenceCountry
  employmentStatus: EmploymentStatus
  sourceOfFunds: SourceOfFunds
  /** Whether the person says they are a politically exposed person. */
  politicallyExposed: boolean
  /** Null until a check asks for it and the person answers. */
  expectedActivity: ExpectedActivity | null
}

/**
 * The answers as a form sends them. Each one has a message of its own,
 * so a form can show it under the field it belongs to.
 */
export const onboardingAnswersSchema = z.object({
  residenceCountry: z.enum(RESIDENCE_COUNTRIES, {
    error: 'Choose the country you live in',
  }),
  employmentStatus: z.enum(EMPLOYMENT_STATUSES, {
    error: 'Choose your employment status',
  }),
  sourceOfFunds: z.enum(SOURCES_OF_FUNDS, {
    error: 'Choose the main source of your money',
  }),
  politicallyExposed: z.boolean({ error: 'Choose yes or no' }),
  expectedActivity: z
    .enum(EXPECTED_ACTIVITY, { error: 'Choose an amount' })
    .nullable()
    .optional(),
})
export type OnboardingAnswersInput = z.input<typeof onboardingAnswersSchema>

/** The stored form of what a form sent: a missing answer becomes null. */
export function toAnswers(
  input: z.output<typeof onboardingAnswersSchema>
): OnboardingAnswers {
  return {
    residenceCountry: input.residenceCountry,
    employmentStatus: input.employmentStatus,
    sourceOfFunds: input.sourceOfFunds,
    politicallyExposed: input.politicallyExposed,
    expectedActivity: input.expectedActivity ?? null,
  }
}

/**
 * The one more thing a check can ask for. Each request names the
 * answer that settles it, so the form knows which question to add and
 * the server knows when the request has been met.
 */
export const INFO_REQUESTS = ['expected_activity'] as const
export type InfoRequest = (typeof INFO_REQUESTS)[number]

export function isInfoRequest(value: unknown): value is InfoRequest {
  return (
    typeof value === 'string' &&
    (INFO_REQUESTS as readonly string[]).includes(value)
  )
}

export const INFO_REQUEST_FIELD = {
  expected_activity: 'expectedActivity',
} as const satisfies Record<InfoRequest, keyof OnboardingAnswers>

/**
 * What the person is asked, for each request, and what they are told
 * when they send again without an answer.
 */
export const INFO_REQUEST_COPY: Record<
  InfoRequest,
  { question: string; hint: string; missing: string }
> = {
  expected_activity: {
    question: 'How much do you expect to move each month?',
    hint: 'An estimate is fine. It helps us tell normal activity from unusual activity.',
    missing: 'Choose an amount',
  },
}

/** Whether the answers hold what was asked for. True when nothing was. */
export function isInfoRequestMet(
  answers: Pick<OnboardingAnswers, 'expectedActivity'>,
  request: InfoRequest | null
): boolean {
  if (request === null) return true
  return answers[INFO_REQUEST_FIELD[request]] !== null
}
