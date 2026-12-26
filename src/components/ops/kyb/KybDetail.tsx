'use client'

import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'

import {
  Badge,
  DataTable,
  ShortId,
  StatusPill,
  Timeline,
  type DataTableColumn,
  type TimelineStep,
} from '@acme/ui'
import { rolesOf } from '~components/business/BusinessRecord'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { formatTime } from '~components/ops/format'
import { CustomerCard } from '~components/ops/record/CustomerCard'
import {
  Fact,
  Facts,
  MUTED,
  Section,
  times,
} from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { customerTransfersHref } from '~components/ops/transfers/transfers-query'
import {
  BUSINESS_ACTIVITY_LABELS,
  CONTROL_TYPE_LABELS,
  formatShare,
  LEGAL_FORM_LABELS,
  NO_OWNER_REASON_LABELS,
} from '~domain/business/details'
import { REVIEW_FLAGS } from '~domain/business/parties'
import { RESIDENCE_COUNTRY_LABELS } from '~domain/onboarding/answers'

import {
  KYB_STATE_PILLS,
  kybApplicationQueryOptions,
  kybReasonWords,
  type KybApplicationDetail,
  type KybApplicationMove,
  type KybApplicationState,
} from './kyb-query'
import { KybActions } from './KybActions'

type Finding = KybApplicationDetail['application']['companyFinding']

const OUTCOMES = {
  clear: { tone: 'success', label: 'Clear' },
  refer: { tone: 'warning', label: 'Look closer' },
  failed: { tone: 'danger', label: 'Failed' },
} as const

const FindingBadge = ({ finding }: { finding: Finding }) =>
  finding ? (
    <Badge tone={OUTCOMES[finding.outcome].tone} size="sm">
      {OUTCOMES[finding.outcome].label}
    </Badge>
  ) : (
    <Badge tone="neutral" size="sm">
      Not checked yet
    </Badge>
  )

/** "the company", "the company and Viktor Dane", "A, B and C". */
const inWords = (names: readonly (string | false)[]) => {
  const all = names.filter(Boolean)
  return all.length > 1
    ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`
    : all.join('')
}

/** A company that was named before, and what the check of it found. */
const replacedWords = ({
  legalName,
  finding,
}: KybApplicationDetail['replacedCompanies'][number]) =>
  [
    `The applicant named ${legalName} before, and ${
      finding.outcome === 'failed'
        ? 'its check failed.'
        : 'its check asked for a closer look.'
    }`,
    finding.reason && kybReasonWords(finding.reason),
  ]
    .filter(Boolean)
    .join(' ')

/** What a reviewer has to weigh, in the order it matters. */
function LookAt({ detail }: { detail: KybApplicationDetail }) {
  const { application, flags } = detail
  const failed = [
    application.companyFinding?.outcome === 'failed' && 'the company',
    ...application.people.map(
      (person) => person.finding?.outcome === 'failed' && person.name
    ),
  ].filter(Boolean)
  const referred = [
    application.companyFinding?.outcome === 'refer' && 'the company',
    ...application.people.map(
      (person) => person.finding?.outcome === 'refer' && person.name
    ),
  ].filter(Boolean)
  const points = [
    failed.length > 0 && `The check failed for ${inWords(failed)}.`,
    referred.length > 0 &&
      `The check asks for a closer look at ${inWords(referred)}.`,
    ...flags.flatMap((flag) =>
      flag === 'COMPANY_REPLACED'
        ? detail.replacedCompanies.map(replacedWords)
        : [REVIEW_FLAGS[flag]]
    ),
  ].filter((point): point is string => Boolean(point))

  return points.length > 0 ? (
    <ul className="flex list-disc flex-col gap-2 pl-5 text-body-sm text-fg">
      {points.map((point) => (
        <li key={point}>{point}</li>
      ))}
    </ul>
  ) : (
    <p className="text-body-sm text-fg-muted">
      {application.companyFinding
        ? 'Every check is clear and nothing is flagged.'
        : 'The checks have not reported yet.'}
    </p>
  )
}

type PersonChange = NonNullable<
  KybApplicationDetail['changes']
>['people'][number]

const FIELD_WORDS = {
  country: 'country',
  shareBps: 'share',
  control: 'control',
  isDirector: 'role',
  isSeniorManager: 'role',
  authority: 'authority',
  politicallyExposed: 'answer on public office',
  throughCompany: 'way of holding the share',
} as const satisfies Record<PersonChange['fields'][number], string>

function changeWords({ name, change, fields }: PersonChange): string {
  switch (change) {
    case 'added':
      return `${name} was added.`
    case 'removed':
      return `${name} was taken off the list.`
    case 'changed':
      return `Changed for ${name}: ${inWords([
        ...new Set(fields.map((field) => FIELD_WORDS[field])),
      ])}.`
  }
}

function Changes({
  changes,
}: {
  changes: NonNullable<KybApplicationDetail['changes']>
}) {
  const points = [
    ...(changes.company ? ['Another company was chosen.'] : []),
    ...changes.people.map(changeWords),
  ]
  return (
    <Section title="Changed since it was last sent">
      {points.length > 0 ? (
        <ul className="flex list-disc flex-col gap-2 pl-5 text-body-sm text-fg">
          {points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      ) : (
        <p className="text-body-sm text-fg-muted">
          Nothing. It was sent again as it was.
        </p>
      )}
    </Section>
  )
}

function stepsOf(moves: readonly KybApplicationMove[]): TimelineStep[] {
  return moves.map((move, index) => {
    const last = index === moves.length - 1
    const who =
      move.actor.type === 'operator'
        ? `By ${move.actor.name ?? move.actor.id ?? 'a member of staff'}.`
        : move.actor.type === 'user'
          ? 'By the applicant.'
          : undefined
    return {
      id: move.id,
      title: KYB_STATE_PILLS[move.to as KybApplicationState]?.label ?? move.to,
      description:
        [move.reason && kybReasonWords(move.reason), who]
          .filter(Boolean)
          .join(' ') || undefined,
      at: move.at,
      tone: ['rejected', 'expired'].includes(move.to)
        ? 'failed'
        : !last || move.to === 'approved'
          ? 'done'
          : 'attention',
    }
  })
}

/** Where the application stands, by whom and why, for the top of its page. */
function standingOf({ application, timeline }: KybApplicationDetail): string {
  const removed = application.purgedAt
    ? ` The names were removed ${formatTime(application.purgedAt)}, when their time was up.`
    : ''
  const move = timeline.at(-1)
  if (application.state === 'in_review') {
    const came = move?.to === 'in_review' ? move.at : application.updatedAt
    return `It has waited for a reviewer since ${formatTime(came)}.${removed}`
  }
  if (!move || move.actor.type !== 'operator') {
    return `Applied ${formatTime(application.createdAt)}.${removed}`
  }
  const who = move.actor.name ?? move.actor.id ?? 'a member of staff'
  const why = move.reason ? ` ${kybReasonWords(move.reason)}` : ''
  const when = formatTime(move.at)
  const words = {
    approved: `Approved by ${who}, ${when}.${why} The business is verified.`,
    needs_info: `${who} asked for a change, ${when}.${why} It waits for the applicant.`,
    rejected: `Rejected by ${who}, ${when}.${why} ${
      application.retryAllowed
        ? 'The business can apply again.'
        : 'The business cannot apply again, and is not told why.'
    }`,
  }[application.state as string]
  return `${words ?? `Applied ${formatTime(application.createdAt)}.`}${removed}`
}

/** The company as it was sent, and what the check of it found. */
function Company({ application }: Pick<KybApplicationDetail, 'application'>) {
  const { company, companyFinding } = application
  if (!company) {
    return (
      <Section title="The company">
        <p className={MUTED}>No company is on file.</p>
      </Section>
    )
  }
  return (
    <Section
      title="The company"
      aside={<FindingBadge finding={companyFinding} />}
    >
      {companyFinding?.reason && (
        <p className="text-body-sm text-fg">
          {kybReasonWords(companyFinding.reason)}
        </p>
      )}
      <Facts>
        <Fact label="Legal name">{company.legalName}</Fact>
        <Fact label="Form">{LEGAL_FORM_LABELS[company.legalForm]}</Fact>
        <Fact label="Registration no.">{company.registrationNumber}</Fact>
        <Fact label="Country">{RESIDENCE_COUNTRY_LABELS[company.country]}</Fact>
        <Fact label="Registered address">{company.registeredAddress}</Fact>
        <Fact label="Activity">
          {BUSINESS_ACTIVITY_LABELS[company.activity]}
        </Fact>
      </Facts>
    </Section>
  )
}

type Person = KybApplicationDetail['application']['people'][number]

const lowerFirst = (words: string) =>
  words.charAt(0).toLowerCase() + words.slice(1)

/** What there is to say of a person besides the name, in one line. */
const aboutPerson = (person: Person) =>
  [
    rolesOf(person),
    person.throughCompany && 'Holds the share through another company',
    person.control &&
      `Controls it: ${lowerFirst(CONTROL_TYPE_LABELS[person.control])}`,
  ]
    .filter(Boolean)
    .join('. ')

const PEOPLE_COLUMNS: DataTableColumn<Person>[] = [
  {
    id: 'name',
    header: 'Person',
    grow: true,
    nowrap: false,
    cell: (person) => (
      <span className="flex flex-col gap-1">
        <span className="flex flex-wrap items-center gap-2">
          {person.name}
          {person.isOwner && (
            <Badge tone="neutral" size="sm">
              Owner
            </Badge>
          )}
          {person.politicallyExposed && (
            <Badge tone="warning" size="sm">
              Politically exposed
            </Badge>
          )}
        </span>
        {[
          aboutPerson(person),
          person.finding?.reason && kybReasonWords(person.finding.reason),
        ]
          .filter(Boolean)
          .map((line) => (
            <span key={line} className="font-normal text-fg-muted">
              {line}
            </span>
          ))}
      </span>
    ),
  },
  {
    id: 'share',
    header: 'Share',
    numeric: true,
    width: '5rem',
    cell: (person) => formatShare(person.shareBps),
  },
  {
    id: 'country',
    header: 'Lives in',
    width: '7rem',
    cell: (person) => RESIDENCE_COUNTRY_LABELS[person.country],
  },
  {
    id: 'check',
    header: 'Check',
    width: '8rem',
    onSmall: 'aside',
    cell: (person) => <FindingBadge finding={person.finding} />,
  },
]

function KybView({
  detail,
  demo,
}: {
  detail: KybApplicationDetail
  demo: boolean
}) {
  const { application, timeline, changes } = detail
  const headingId = useId()
  // The buttons stay on the page after one was pressed, with the answer
  const inReview = application.state === 'in_review'
  const [wasInReview, setWasInReview] = useState(inReview)
  if (inReview && !wasInReview) setWasInReview(true)
  const { applicant, customerId } = application

  return (
    <>
      <RecordHeader
        title={`Business review, ${application.legalName ?? 'a business with no name on file'}`}
        status={<StatusPill {...KYB_STATE_PILLS[application.state]} />}
      >
        {standingOf(detail)}
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <CustomerCard
              customer={{ id: customerId, ...applicant }}
              href={customerTransfersHref(customerId)}
            />
            <Section title="Application">
              <Facts>
                <Fact label="Owner from">
                  {application.thresholdBps === null
                    ? 'Not sent yet'
                    : `A share of ${formatShare(application.thresholdBps)}`}
                </Fact>
                {application.noOwnerReason && (
                  <Fact label="No owner named">
                    {NO_OWNER_REASON_LABELS[application.noOwnerReason]}
                  </Fact>
                )}
                <Fact label="Sent">{times(application.submissions)}</Fact>
                <Fact label="Applied" at={application.createdAt} />
                {application.providerReference && (
                  <Fact label="Reference">
                    <ShortId
                      value={application.providerReference}
                      label="provider's reference"
                    />
                  </Fact>
                )}
                <Fact label="Application id">
                  <ShortId value={application.id} label="application id" />
                </Fact>
              </Facts>
            </Section>
          </>
        }
        past={
          <>
            <Section title="Timeline">
              <Timeline steps={stepsOf(timeline)} />
            </Section>
            <AuditTrail trail={detail.auditTrail} />
          </>
        }
      >
        {wasInReview && (
          <ActionsSection title="Decision" headingId={headingId}>
            <KybActions detail={detail} headingId={headingId} demo={demo} />
          </ActionsSection>
        )}
        <Section title="What to look at">
          <LookAt detail={detail} />
        </Section>
        {changes && <Changes changes={changes} />}
        <Company application={application} />
        {application.people.length > 0 ? (
          <Section title="The people behind it" flush>
            <DataTable
              columns={PEOPLE_COLUMNS}
              rows={application.people}
              rowKey={(person) => person.id}
              caption="The people behind the business, and what the check of each found"
              empty={{ title: 'Nobody is on file' }}
              // Loaded with the application: no load to keep room for
              minHeight={0}
            />
          </Section>
        ) : (
          <Section title="The people behind it">
            <p className={MUTED}>Nobody is on file.</p>
          </Section>
        )}
      </RecordLayout>
    </>
  )
}

/**
 * One business application, with what a reviewer needs to decide it: the
 * decision, what to look at first, what changed since the last sending, the
 * company and the people with what the checks found, then every move and the
 * audit trail.
 */
export function KybDetail({
  applicationId,
  demo = false,
}: {
  applicationId: string
  /** Whether this is the public demo, where nobody answers a request. */
  demo?: boolean
}) {
  const detail = useQuery(kybApplicationQueryOptions(applicationId))
  return (
    <RecordPage
      back={{ href: '/ops/kyb', label: 'All business reviews' }}
      noun="application"
      query={detail}
    >
      {(data) => <KybView detail={data} demo={demo} />}
    </RecordPage>
  )
}
