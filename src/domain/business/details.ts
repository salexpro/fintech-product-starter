import { z } from 'zod'

import {
  RESIDENCE_COUNTRIES,
  type ResidenceCountry,
} from '../onboarding/answers'
import { SANDBOX_COMPANY_IDS, SANDBOX_PERSON_IDS } from './sandbox'

/**
 * What an applicant tells us about a business: the company, the people
 * behind it and the applicant. Every answer is a choice from a list or
 * a share. There is no document, birth date, home address or ID number,
 * because this app runs as a public demo. See
 * docs/flows/business-onboarding.md for what a real product adds.
 */

export const LEGAL_FORMS = ['private_limited', 'corporation'] as const
export type LegalForm = (typeof LEGAL_FORMS)[number]
export const LEGAL_FORM_LABELS: Record<LegalForm, string> = {
  private_limited: 'Private limited company',
  corporation: 'Corporation',
}

export const BUSINESS_ACTIVITIES = [
  'food_and_drink',
  'transport',
  'design_and_media',
  'software',
] as const
export type BusinessActivity = (typeof BUSINESS_ACTIVITIES)[number]
export const BUSINESS_ACTIVITY_LABELS: Record<BusinessActivity, string> = {
  food_and_drink: 'Food and drink',
  transport: 'Transport',
  design_and_media: 'Design and media',
  software: 'Software',
}

/** How a person controls a business other than by the size of a share. */
export const CONTROL_TYPES = [
  'voting_rights',
  'appoints_board',
  'other_means',
] as const
export type ControlType = (typeof CONTROL_TYPES)[number]
export const CONTROL_TYPE_LABELS: Record<ControlType, string> = {
  voting_rights: 'Most of the votes',
  appoints_board: 'Can appoint or remove the board',
  other_means: 'By an agreement or other means',
}

/** Why the applicant may act for the business. */
export const AUTHORITIES = [
  'director',
  'employee',
  'power_of_attorney',
] as const
export type Authority = (typeof AUTHORITIES)[number]
export const AUTHORITY_LABELS: Record<Authority, string> = {
  director: 'I am a director',
  employee: 'I work there and was given the authority',
  power_of_attorney: 'I hold a power of attorney',
}
/** The same, as staff read it about the applicant. */
export const AUTHORITY_STAFF_LABELS: Record<Authority, string> = {
  director: 'Director',
  employee: 'Employee with authority',
  power_of_attorney: 'Power of attorney',
}

/** Why no owner is named: nobody holds enough and nobody has control. */
export const NO_OWNER_REASONS = ['spread_out', 'listed', 'not_found'] as const
export type NoOwnerReason = (typeof NO_OWNER_REASONS)[number]
export const NO_OWNER_REASON_LABELS: Record<NoOwnerReason, string> = {
  spread_out: 'Ownership is spread over many people',
  listed: 'Its shares trade on a stock exchange',
  not_found: 'We tried and could not find out',
}

/** The whole of a business, in hundredths of a percent. */
export const FULL_SHARE_BPS = 10_000

/** The shares the form offers. The API takes any whole number of bps. */
export const SHARE_CHOICES_BPS = [
  0, 1_000, 2_000, 2_499, 2_500, 3_333, 4_000, 5_000, 6_000, 7_500, 10_000,
] as const

/** A share in words: 2499 is "24.99%", 2500 is "25%". */
export function formatShare(bps: number): string {
  const whole = Math.trunc(bps / 100)
  const rest = String(bps % 100).padStart(2, '0')
  return rest === '00' ? `${whole}%` : `${whole}.${rest}%`
}

/** How many people one application lists, the applicant among them. */
export const MAX_PARTIES = 10

const shareSchema = z
  .int({ error: 'Choose how large the share is' })
  .min(0, { error: 'A share is from 0% to 100%' })
  .max(FULL_SHARE_BPS, { error: 'A share is from 0% to 100%' })

const holdingShape = {
  shareBps: shareSchema,
  control: z
    .enum(CONTROL_TYPES, { error: 'Choose a kind of control' })
    .nullable(),
  isSeniorManager: z.boolean(),
  politicallyExposed: z.boolean({ error: 'Choose yes or no' }),
  /** Whether the share is held through another company. */
  throughCompany: z.boolean(),
}

export const personInputSchema = z
  .object({
    person: z.enum(SANDBOX_PERSON_IDS, { error: 'Choose who it is' }),
    isDirector: z.boolean(),
    ...holdingShape,
  })
  .refine(
    (person) =>
      person.shareBps > 0 ||
      person.control !== null ||
      person.isDirector ||
      person.isSeniorManager,
    { path: ['shareBps'], error: 'Give them a share, control or a role' }
  )
export type PersonInput = z.output<typeof personInputSchema>

export const applicantInputSchema = z.object({
  country: z.enum(RESIDENCE_COUNTRIES, {
    error: 'Choose the country you live in',
  }),
  authority: z.enum(AUTHORITIES, {
    error: 'Choose how you may act for the business',
  }),
  ...holdingShape,
})
export type ApplicantInput = z.output<typeof applicantInputSchema>

const companySchema = z.enum(SANDBOX_COMPANY_IDS, {
  error: 'Choose which company it is',
})
const peopleSchema = z
  .array(personInputSchema)
  .max(MAX_PARTIES - 1, { error: `List at most ${MAX_PARTIES - 1} people` })
  .refine(
    (people) =>
      new Set(people.map(({ person }) => person)).size === people.length,
    { error: 'Each person is listed once' }
  )
const noOwnerReasonSchema = z.enum(NO_OWNER_REASONS, {
  error: 'Choose why no owner is named',
})

/** What a sending needs. The rules across people are in parties.ts. */
export const businessDetailsSchema = z.object({
  company: companySchema,
  applicant: applicantInputSchema,
  people: peopleSchema,
  noOwnerReason: noOwnerReasonSchema.nullish(),
})
export type BusinessDetailsInput = z.output<typeof businessDetailsSchema>

/** What a draft may hold: any part left out, and each part given whole. */
export const businessDraftSchema = z.object({
  company: companySchema.nullish(),
  applicant: applicantInputSchema.nullish(),
  people: peopleSchema.default([]),
  noOwnerReason: noOwnerReasonSchema.nullish(),
})
export type BusinessDraftInput = z.output<typeof businessDraftSchema>

/** One of the people behind a business, as the product keeps them. */
export interface Party {
  name: string
  country: ResidenceCountry
  shareBps: number
  control: ControlType | null
  isDirector: boolean
  isSeniorManager: boolean
  isApplicant: boolean
  /** Set for the applicant, and for nobody else. */
  authority: Authority | null
  politicallyExposed: boolean
  throughCompany: boolean
}
