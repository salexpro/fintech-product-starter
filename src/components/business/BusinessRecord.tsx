import type { ReactNode } from 'react'

import { Badge, InfoList, InfoRow } from '@acme/ui'
import {
  AUTHORITY_STAFF_LABELS,
  BUSINESS_ACTIVITY_LABELS,
  CONTROL_TYPE_LABELS,
  formatShare,
  LEGAL_FORM_LABELS,
  type Party,
} from '~domain/business/details'
import { RESIDENCE_COUNTRY_LABELS } from '~domain/onboarding/answers'

import type { BusinessApplicationData } from './business-query'

type Company = Omit<NonNullable<BusinessApplicationData['company']>, 'pick'>

/** The facts of a company, for the applicant and for staff. */
export function CompanyFacts({
  company,
  children,
}: {
  company: Company
  /** More rows, such as what the check found. */
  children?: ReactNode
}) {
  return (
    <InfoList>
      <InfoRow label="Legal name" value={company.legalName} />
      <InfoRow label="Form" value={LEGAL_FORM_LABELS[company.legalForm]} />
      <InfoRow
        label="Registration number"
        value={
          <span className="[overflow-wrap:anywhere]">
            {company.registrationNumber}
          </span>
        }
      />
      <InfoRow
        label="Country"
        value={RESIDENCE_COUNTRY_LABELS[company.country]}
      />
      <InfoRow label="Registered address" value={company.registeredAddress} />
      <InfoRow
        label="Activity"
        value={BUSINESS_ACTIVITY_LABELS[company.activity]}
      />
      {children}
    </InfoList>
  )
}

/** What a person is to the business, in a few words. */
export function rolesOf(person: Party): string {
  return [
    person.authority &&
      `Applicant (${AUTHORITY_STAFF_LABELS[person.authority].toLowerCase()})`,
    person.isDirector && person.authority !== 'director' && 'Director',
    person.isSeniorManager && 'Senior manager',
  ]
    .filter(Boolean)
    .join(', ')
}

/** One person behind a business: their share, control and roles. */
export function PersonFacts({
  person,
  badges,
  children,
}: {
  person: Party
  /** Shown next to the name. */
  badges?: ReactNode
  /** Shown under the name, such as what the check found. */
  children?: ReactNode
}) {
  const roles = rolesOf(person)
  return (
    <div className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-label [overflow-wrap:anywhere] text-fg">
          {person.name}
        </h3>
        {badges}
      </div>
      {children}
      <InfoList>
        <InfoRow
          label="Share"
          value={`${formatShare(person.shareBps)}${person.throughCompany ? ', through another company' : ''}`}
        />
        {person.control && (
          <InfoRow
            label="Control"
            value={CONTROL_TYPE_LABELS[person.control]}
          />
        )}
        {roles && <InfoRow label="Role" value={roles} />}
        <InfoRow
          label="Lives in"
          value={RESIDENCE_COUNTRY_LABELS[person.country]}
        />
        <InfoRow
          label="Politically exposed"
          value={
            person.politicallyExposed ? <Badge tone="warning">Yes</Badge> : 'No'
          }
        />
      </InfoList>
    </div>
  )
}
