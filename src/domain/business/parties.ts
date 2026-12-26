import {
  formatShare,
  FULL_SHARE_BPS,
  type BusinessDraftInput,
  type NoOwnerReason,
  type Party,
} from './details'
import { sandboxPerson, type CheckOutcome } from './sandbox'

/**
 * Who owns and controls a business: the rules a sending has to meet,
 * and what a reviewer's eye is drawn to.
 *
 * A beneficial owner holds at least the threshold, or has control some
 * other way. Both are always asked. With nobody found by either, a
 * reason and a senior manager stand in.
 */

/** The highest threshold the setting takes, and its default: 25%. */
export const MAX_OWNER_THRESHOLD_BPS = 2_500

/** The people of an application, the applicant first. */
export function toParties(
  input: Pick<BusinessDraftInput, 'applicant' | 'people'>,
  applicantName: string
): Party[] {
  const holding = (
    given: Pick<
      Party,
      | 'shareBps'
      | 'control'
      | 'isSeniorManager'
      | 'politicallyExposed'
      | 'throughCompany'
    >
  ) => ({
    shareBps: given.shareBps,
    control: given.control,
    isSeniorManager: given.isSeniorManager,
    politicallyExposed: given.politicallyExposed,
    // Without a share there is nothing to hold through a company
    throughCompany: given.throughCompany && given.shareBps > 0,
  })
  const { applicant } = input
  return [
    ...(applicant
      ? [
          {
            name: applicantName,
            country: applicant.country,
            ...holding(applicant),
            isDirector: applicant.authority === 'director',
            isApplicant: true,
            authority: applicant.authority,
          },
        ]
      : []),
    ...input.people.map((given) => {
      const { name, country } = sandboxPerson(given.person)
      return {
        name,
        country,
        ...holding(given),
        isDirector: given.isDirector,
        isApplicant: false,
        authority: null,
      }
    }),
  ]
}

const totalShare = (parties: readonly Pick<Party, 'shareBps'>[]) =>
  parties.reduce((sum, { shareBps }) => sum + shareBps, 0)

/** Whether a person owns or controls the business, by the threshold given. */
export function isBeneficialOwner(
  party: Pick<Party, 'shareBps' | 'control'>,
  thresholdBps: number
): boolean {
  return party.shareBps >= thresholdBps || party.control !== null
}

export interface OwnershipInput {
  parties: readonly Party[]
  noOwnerReason: NoOwnerReason | null
  thresholdBps: number
}

/** Something wrong with what was sent, with the part of the form it is in. */
export interface OwnershipProblem {
  path: 'people' | 'noOwnerReason'
  message: string
}

/** Why the people of an application cannot be sent as they are. */
export function ownershipProblems({
  parties,
  noOwnerReason,
  thresholdBps,
}: OwnershipInput): OwnershipProblem[] {
  const total = totalShare(parties)
  if (total > FULL_SHARE_BPS) {
    return [
      {
        path: 'people',
        message: `The shares add up to ${formatShare(total)}. They cannot pass 100%.`,
      },
    ]
  }
  if (parties.some((party) => isBeneficialOwner(party, thresholdBps))) return []
  if (noOwnerReason === null) {
    return [
      {
        path: 'noOwnerReason',
        message: `Nobody holds ${formatShare(thresholdBps)} or more or has control. Add who does, or say why there is nobody.`,
      },
    ]
  }
  if (!parties.some((party) => party.isSeniorManager)) {
    return [
      {
        path: 'people',
        message: 'With no owner named, list at least one senior manager.',
      },
    ]
  }
  return []
}

/**
 * What a reviewer should look at although nothing failed. An approval
 * with any of these needs a reason.
 */
export const REVIEW_FLAGS = {
  UNDECLARED_SHARE:
    'The shares listed leave out enough for one more owner. Someone may be missing.',
  OWNED_THROUGH_COMPANY:
    'A share is held through another company. Who owns that one is not recorded.',
  APPLICANT_NOT_DIRECTOR: 'The applicant is not a director.',
  NO_OWNER_NAMED: 'No owner is named. A senior manager stands in.',
  DECLARED_EXPOSED: 'Someone says they are politically exposed.',
  COMPANY_REPLACED:
    'Another company was named before, and the check of it was not clear.',
  REMOVED_AFTER_CHECK:
    'Someone was taken off the list after a check of them that was not clear.',
} as const satisfies Record<string, string>
export type ReviewFlag = keyof typeof REVIEW_FLAGS
export const REVIEW_FLAG_CODES = Object.keys(REVIEW_FLAGS) as [
  ReviewFlag,
  ...ReviewFlag[],
]

/** A person as an earlier sending listed them, with what the check found. */
type Identity = Pick<Party, 'name' | 'country' | 'isApplicant'>
export type CheckedParty = Identity & {
  outcome: CheckOutcome | null
}

/**
 * The applicant is one person, whatever they correct about themselves.
 * Anyone else is known by their name and country.
 */
const sameParty = (a: Identity, b: Identity) =>
  (a.isApplicant && b.isApplicant) ||
  (a.name === b.name && a.country === b.country)

/** A company as an earlier sending named it, with what the check found. */
export interface CheckedCompany {
  registrationNumber: string | null
  outcome: CheckOutcome | null
}

/**
 * The companies of earlier sendings, oldest first, that the application
 * no longer names and whose check was not clear. Each one once, as it
 * was found last.
 */
export function replacedCompanies<Company extends CheckedCompany>(
  earlier: readonly Company[],
  registrationNumber: string | null
): Company[] {
  const last = new Map(
    earlier.map((company) => [company.registrationNumber, company])
  )
  return [...last.values()].filter(
    (company) =>
      company.outcome !== null &&
      company.outcome !== 'clear' &&
      company.registrationNumber !== registrationNumber
  )
}

export function reviewFlags(input: {
  parties: readonly Party[]
  thresholdBps: number
  /** Everyone the customer listed in an earlier sending. */
  earlier: readonly CheckedParty[]
  /** Whether replacedCompanies found any. */
  companyReplaced: boolean
}): ReviewFlag[] {
  const { parties, thresholdBps, earlier } = input
  const applies: Record<ReviewFlag, boolean> = {
    UNDECLARED_SHARE: FULL_SHARE_BPS - totalShare(parties) >= thresholdBps,
    OWNED_THROUGH_COMPANY: parties.some((party) => party.throughCompany),
    APPLICANT_NOT_DIRECTOR: parties.some(
      (party) => party.isApplicant && !party.isDirector
    ),
    NO_OWNER_NAMED: !parties.some((party) =>
      isBeneficialOwner(party, thresholdBps)
    ),
    DECLARED_EXPOSED: parties.some((party) => party.politicallyExposed),
    COMPANY_REPLACED: input.companyReplaced,
    REMOVED_AFTER_CHECK: earlier.some(
      (before) =>
        before.outcome !== null &&
        before.outcome !== 'clear' &&
        !parties.some((party) => sameParty(party, before))
    ),
  }
  return REVIEW_FLAG_CODES.filter((flag) => applies[flag])
}

/** What can differ about a person who stays on the list. */
export const PARTY_FIELDS = [
  'country',
  'shareBps',
  'control',
  'isDirector',
  'isSeniorManager',
  'authority',
  'politicallyExposed',
  'throughCompany',
] as const satisfies readonly (keyof Party)[]
export type PartyField = (typeof PARTY_FIELDS)[number]

/** How the people differ from the sending before. */
export interface PartyChange {
  name: string
  change: 'added' | 'removed' | 'changed'
  /** What is different, for someone who stays. */
  fields: PartyField[]
}

export function partyChanges(
  before: readonly Party[],
  after: readonly Party[]
): PartyChange[] {
  return [
    ...after.flatMap((party): PartyChange[] => {
      const was = before.find((other) => sameParty(other, party))
      if (!was) return [{ name: party.name, change: 'added', fields: [] }]
      const fields = PARTY_FIELDS.filter((field) => was[field] !== party[field])
      return fields.length > 0
        ? [{ name: party.name, change: 'changed', fields }]
        : []
    }),
    ...before
      .filter((was) => !after.some((party) => sameParty(party, was)))
      .map(({ name }): PartyChange => ({
        name,
        change: 'removed',
        fields: [],
      })),
  ]
}
