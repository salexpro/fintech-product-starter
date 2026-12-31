import {
  applicantInputSchema,
  businessDetailsSchema,
  businessDraftSchema,
  personInputSchema,
  type BusinessDetailsInput,
  type BusinessDraftInput,
} from '~domain/business/details'
import {
  isBeneficialOwner,
  ownershipProblems,
  toParties,
} from '~domain/business/parties'

import type { BusinessApplicationData } from './business-query'

/**
 * What the fields of the business form hold, and how that becomes a
 * request. An empty string is a question not answered yet.
 */
export interface HoldingValues {
  shareBps: string
  control: string
  isSeniorManager: boolean
  politicallyExposed: '' | 'yes' | 'no'
  throughCompany: boolean
}
export interface ApplicantValues extends HoldingValues {
  country: string
  authority: string
}
export interface PersonValues extends HoldingValues {
  /** Stays with the person while the list changes. */
  key: string
  person: string
  isDirector: boolean
}
export interface BusinessValues {
  company: string
  applicant: ApplicantValues
  people: PersonValues[]
  noOwnerReason: string
}

/** What a select sends for "no control": an empty value is not allowed. */
export const NO_CONTROL = 'none'

/** The parts of the form, in the order they are asked. */
export const FORM_STEPS = ['company', 'applicant', 'people'] as const
export type FormStep = (typeof FORM_STEPS)[number]

const EMPTY_HOLDING: HoldingValues = {
  shareBps: '',
  control: NO_CONTROL,
  isSeniorManager: false,
  politicallyExposed: '',
  throughCompany: false,
}

let made = 0
export const newPerson = (): PersonValues => ({
  key: `person-${(made += 1)}`,
  person: '',
  isDirector: false,
  ...EMPTY_HOLDING,
})

/** The form as the applicant last left it, or an empty one. */
export function valuesOf(
  application: BusinessApplicationData | null
): BusinessValues {
  const holdingOf = (
    party: BusinessApplicationData['people'][number]
  ): HoldingValues => ({
    shareBps: String(party.shareBps),
    control: party.control ?? NO_CONTROL,
    isSeniorManager: party.isSeniorManager,
    politicallyExposed: party.politicallyExposed ? 'yes' : 'no',
    throughCompany: party.throughCompany,
  })
  const applicant = application?.people.find((party) => party.isApplicant)
  return {
    company: application?.company?.pick ?? '',
    applicant: applicant
      ? {
          country: applicant.country,
          authority: applicant.authority ?? '',
          ...holdingOf(applicant),
        }
      : { country: '', authority: '', ...EMPTY_HOLDING },
    people: (application?.people ?? [])
      .filter((party) => !party.isApplicant)
      .map((party) => ({
        ...newPerson(),
        person: party.pick ?? '',
        isDirector: party.isDirector,
        ...holdingOf(party),
      })),
    noOwnerReason: application?.noOwnerReason ?? '',
  }
}

const holdingRequest = (values: HoldingValues) => ({
  shareBps: values.shareBps === '' ? undefined : Number(values.shareBps),
  control: values.control === NO_CONTROL ? null : values.control,
  isSeniorManager: values.isSeniorManager,
  politicallyExposed:
    values.politicallyExposed === ''
      ? undefined
      : values.politicallyExposed === 'yes',
  throughCompany: values.throughCompany,
})

const applicantRequest = (values: ApplicantValues) => ({
  country: values.country || undefined,
  authority: values.authority || undefined,
  ...holdingRequest(values),
})

/** Whether the applicant answered anything about themselves. */
const isTouched = ({ applicant }: BusinessValues) =>
  applicant.country !== '' ||
  applicant.authority !== '' ||
  applicant.shareBps !== '' ||
  applicant.politicallyExposed !== '' ||
  applicant.control !== NO_CONTROL ||
  applicant.isSeniorManager ||
  applicant.throughCompany

const peopleRequest = (values: BusinessValues) =>
  values.people.map((person) => ({
    person: person.person || undefined,
    isDirector: person.isDirector,
    ...holdingRequest(person),
  }))

type Built<Request> =
  { ok: true; request: Request } | { ok: false; errors: Record<string, string> }

/** One message per field, by its dotted path. */
function errorsOf(
  issues: readonly { path: PropertyKey[]; message: string }[]
): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const issue of issues) {
    const path = issue.path.map(String).join('.')
    if (!(path in errors)) errors[path] = issue.message
  }
  return errors
}

/** The body of "save for later": the parts answered so far, each whole. */
export function draftOf(values: BusinessValues): Built<BusinessDraftInput> {
  const parsed = businessDraftSchema.safeParse({
    company: values.company || null,
    applicant: isTouched(values) ? applicantRequest(values.applicant) : null,
    people: peopleRequest(values),
    noOwnerReason: values.noOwnerReason || null,
  })
  return parsed.success
    ? { ok: true, request: parsed.data }
    : { ok: false, errors: errorsOf(parsed.error.issues) }
}

/**
 * The body of the save behind Next: every part that is whole by now. A
 * part further on may be half answered, and is left out without a word.
 */
export function wholePartsOf(values: BusinessValues): BusinessDraftInput {
  const applicant = applicantInputSchema.safeParse(
    applicantRequest(values.applicant)
  )
  return businessDraftSchema.parse({
    company: values.company || null,
    applicant: applicant.success ? applicant.data : null,
    people: peopleRequest(values).filter(
      (person) => personInputSchema.safeParse(person).success
    ),
    noOwnerReason: values.noOwnerReason || null,
  })
}

/** The body of a sending, held to the rules of ownership as well. */
export function requestOf(
  values: BusinessValues,
  thresholdBps: number
): Built<BusinessDetailsInput> {
  const parsed = businessDetailsSchema.safeParse({
    company: values.company || undefined,
    applicant: applicantRequest(values.applicant),
    people: peopleRequest(values),
    noOwnerReason: values.noOwnerReason || null,
  })
  if (!parsed.success) {
    return { ok: false, errors: errorsOf(parsed.error.issues) }
  }
  const problems = ownershipProblems({
    parties: toParties(parsed.data, ''),
    noOwnerReason: parsed.data.noOwnerReason ?? null,
    thresholdBps,
  })
  return problems.length > 0
    ? {
        ok: false,
        errors: Object.fromEntries(
          problems.map(({ path, message }) => [path, message])
        ),
      }
    : { ok: true, request: parsed.data }
}

/** What is missing in one step, for its Next button. */
export function stepErrors(
  step: FormStep,
  values: BusinessValues
): Record<string, string> {
  if (step === 'company') {
    return values.company ? {} : { company: 'Choose which company it is' }
  }
  const parsed = applicantInputSchema.safeParse(
    applicantRequest(values.applicant)
  )
  if (step === 'people' || parsed.success) return {}
  return errorsOf(
    parsed.error.issues.map((issue) => ({
      ...issue,
      path: ['applicant', ...issue.path],
    }))
  )
}

/** The first step that has one of these errors. */
export function stepOfErrors(errors: Record<string, string>): FormStep {
  const parts = Object.keys(errors).map((path) => path.split('.')[0])
  return FORM_STEPS.find((step) => parts.includes(step)) ?? 'people'
}

/** The shares answered so far, and whether anyone counts as an owner. */
export function ownershipSoFar(values: BusinessValues, thresholdBps: number) {
  const holders = [values.applicant, ...values.people].map((holder) => ({
    shareBps: Number(holder.shareBps),
    control: holder.control === NO_CONTROL ? null : ('other_means' as const),
  }))
  return {
    total: holders.reduce((sum, { shareBps }) => sum + shareBps, 0),
    hasOwner: holders.some((holder) => isBeneficialOwner(holder, thresholdBps)),
  }
}
