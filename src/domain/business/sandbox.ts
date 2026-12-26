import type { ResidenceCountry } from '../onboarding/answers'
import type { BusinessActivity, LegalForm } from './details'

/**
 * A made-up register. The form picks companies and people from it, so
 * a public demo stores nothing a visitor types about a real company or
 * a real person. The server looks a pick up here and stores the details
 * as text, as it would store what a person typed. A real product
 * replaces the input schema (details.ts) and drops this file.
 *
 * `finding` is what the mock provider reports for each. Someone who is
 * not in the register, such as the applicant, is clear.
 */

/** What a check of a company or a person found. */
export const CHECK_OUTCOMES = [
  /** Nothing found. */
  'clear',
  /** Something a person has to look at. */
  'refer',
  /** It did not pass. The application cannot be approved while it stands. */
  'failed',
] as const
export type CheckOutcome = (typeof CHECK_OUTCOMES)[number]

/** The reasons of a finding that the product knows, in words for staff. */
export const FINDING_REASONS = {
  REGISTRY_MISMATCH: 'The details differ from the company register.',
  COMPANY_DISSOLVED: 'The register says the company no longer exists.',
  PEP_MATCH: 'May be a politically exposed person.',
  POSSIBLE_LIST_MATCH: 'The name is close to one on a sanctions list.',
  IDENTITY_NOT_CONFIRMED: 'The identity could not be confirmed.',
  /** The provider's answer said nothing about them. */
  NOT_IN_ANSWER: 'The provider gave no answer about them.',
} as const satisfies Record<string, string>
export type FindingReason = keyof typeof FINDING_REASONS

export interface SandboxFinding {
  outcome: CheckOutcome
  reason: FindingReason | null
}

const clear: SandboxFinding = { outcome: 'clear', reason: null }

export interface SandboxCompany {
  legalName: string
  legalForm: LegalForm
  registrationNumber: string
  country: ResidenceCountry
  registeredAddress: string
  activity: BusinessActivity
  finding: SandboxFinding
  /** The provider is down on the first call about this company. */
  outage?: true
  /** What happens in the sandbox check, for the form. */
  note: string
}

export const SANDBOX_COMPANIES = {
  example_bakery: {
    legalName: 'Example Bakery Lda',
    legalForm: 'private_limited',
    registrationNumber: 'DEMO-PT-1001',
    country: 'PT',
    registeredAddress: '1 Example Street, Lisbon',
    activity: 'food_and_drink',
    finding: clear,
    note: 'The check finds nothing.',
  },
  example_freight: {
    legalName: 'Example Freight GmbH',
    legalForm: 'private_limited',
    registrationNumber: 'DEMO-DE-2002',
    country: 'DE',
    registeredAddress: '2 Example Street, Hamburg',
    activity: 'transport',
    finding: { outcome: 'refer', reason: 'REGISTRY_MISMATCH' },
    note: 'The check finds a difference with the register.',
  },
  example_studio: {
    legalName: 'Example Studio Ltd',
    legalForm: 'private_limited',
    registrationNumber: 'DEMO-GB-3003',
    country: 'GB',
    registeredAddress: '3 Example Street, Leeds',
    activity: 'design_and_media',
    finding: { outcome: 'failed', reason: 'COMPANY_DISSOLVED' },
    note: 'The check fails: the register says it was dissolved.',
  },
  example_outage: {
    legalName: 'Example Outage Inc',
    legalForm: 'corporation',
    registrationNumber: 'DEMO-US-4004',
    country: 'US',
    registeredAddress: '4 Example Street, Austin',
    activity: 'software',
    finding: clear,
    outage: true,
    note: 'The provider is down at first, and the app tries again.',
  },
} as const satisfies Record<string, SandboxCompany>
export type SandboxCompanyId = keyof typeof SANDBOX_COMPANIES
export const SANDBOX_COMPANY_IDS = Object.keys(SANDBOX_COMPANIES) as [
  SandboxCompanyId,
  ...SandboxCompanyId[],
]

export interface SandboxPerson {
  name: string
  country: ResidenceCountry
  finding: SandboxFinding
  note: string
}

export const SANDBOX_PEOPLE = {
  marta_sol: {
    name: 'Marta Sol',
    country: 'PT',
    finding: clear,
    note: 'The check finds nothing.',
  },
  ivo_lund: {
    name: 'Ivo Lund',
    country: 'DE',
    finding: clear,
    note: 'The check finds nothing.',
  },
  otto_lind: {
    name: 'Otto Lind',
    country: 'DE',
    finding: { outcome: 'refer', reason: 'PEP_MATCH' },
    note: 'The check says this person may be politically exposed.',
  },
  hana_reyes: {
    name: 'Hana Reyes',
    country: 'US',
    finding: { outcome: 'refer', reason: 'POSSIBLE_LIST_MATCH' },
    note: 'The check finds a close name on a list.',
  },
  viktor_dane: {
    name: 'Viktor Dane',
    country: 'GB',
    finding: { outcome: 'failed', reason: 'IDENTITY_NOT_CONFIRMED' },
    note: 'The check fails: it cannot confirm who this is.',
  },
} as const satisfies Record<string, SandboxPerson>
export type SandboxPersonId = keyof typeof SANDBOX_PEOPLE
export const SANDBOX_PERSON_IDS = Object.keys(SANDBOX_PEOPLE) as [
  SandboxPersonId,
  ...SandboxPersonId[],
]

const companies: Record<SandboxCompanyId, SandboxCompany> = SANDBOX_COMPANIES
const people: Record<SandboxPersonId, SandboxPerson> = SANDBOX_PEOPLE

export const sandboxCompany = (id: SandboxCompanyId): SandboxCompany =>
  companies[id]
export const sandboxPerson = (id: SandboxPersonId): SandboxPerson => people[id]

/** The pick behind a stored company, to fill the form again, or null. */
export function sandboxCompanyIdOf(
  registrationNumber: string | null
): SandboxCompanyId | null {
  return (
    SANDBOX_COMPANY_IDS.find(
      (id) => companies[id].registrationNumber === registrationNumber
    ) ?? null
  )
}

/** The pick behind a stored person, or null. */
export function sandboxPersonIdOf(name: string): SandboxPersonId | null {
  return SANDBOX_PERSON_IDS.find((id) => people[id].name === name) ?? null
}

/** The register as Markdown tables, for the provider's docs. */
export function sandboxRegisterMarkdown(): string {
  const row = (name: string, { outcome, reason }: SandboxFinding, note = '') =>
    `| ${name} | \`${outcome}\` | ${reason ? `\`${reason}\`` : 'None'} | ${note} |`
  return [
    '| Name | Outcome | Reason | What happens |',
    '| --- | --- | --- | --- |',
    ...SANDBOX_COMPANY_IDS.map((id) =>
      row(companies[id].legalName, companies[id].finding, companies[id].note)
    ),
    ...SANDBOX_PERSON_IDS.map((id) =>
      row(people[id].name, people[id].finding, people[id].note)
    ),
  ].join('\n')
}
