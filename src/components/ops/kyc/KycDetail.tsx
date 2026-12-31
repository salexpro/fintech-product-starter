'use client'

import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'

import {
  Badge,
  ShortId,
  StatusPill,
  Timeline,
  type TimelineStep,
} from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { formatTime } from '~components/ops/format'
import { CustomerCard } from '~components/ops/record/CustomerCard'
import { Fact, Facts, Section, times } from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import {
  EMPLOYMENT_STATUS_LABELS,
  EXPECTED_ACTIVITY_LABELS,
  RESIDENCE_COUNTRY_LABELS,
  SOURCE_OF_FUNDS_LABELS,
  type EmploymentStatus,
  type ExpectedActivity,
  type ResidenceCountry,
  type SourceOfFunds,
} from '~domain/onboarding/answers'
import {
  APPLICATION_REASONS,
  DECLINE_REASONS,
  isDeclineReason,
} from '~domain/onboarding/application'

import { KycActions } from './KycActions'
import {
  applicantName,
  KYC_STATE_PILLS,
  kycApplicationQueryOptions,
  reasonWords,
  type KycApplicationDetail,
  type KycApplicationMove,
  type KycApplicationState,
} from './kyc-query'

const label = <Key extends string>(
  labels: Record<Key, string>,
  value: string | null,
  missing = 'Not answered'
) => (value === null ? missing : (labels[value as Key] ?? value))

/** Who made a move, in words, or nothing for the background work. */
function byWhom(move: KycApplicationMove): string | undefined {
  if (move.actor.type === 'operator') {
    return `By ${move.actor.name ?? move.actor.id ?? 'a member of staff'}.`
  }
  if (move.actor.type === 'user') return 'By the customer.'
  return undefined
}

/** How a step stands on the timeline, from where the move went. */
function toneOf(to: string, last: boolean): TimelineStep['tone'] {
  if (to === 'rejected' || to === 'expired') return 'failed'
  if (!last || to === 'approved') return 'done'
  return ['in_review', 'needs_info', 'hosted_check'].includes(to)
    ? 'attention'
    : 'current'
}

/**
 * Every move, in words for staff: the state it went to, why, in the
 * provider's own words when they were not a code the product knows,
 * and who made it. Never the provider's raw answer: the API does not
 * carry it.
 */
function stepsOf(moves: readonly KycApplicationMove[]): TimelineStep[] {
  return moves.map((move, index) => ({
    id: move.id,
    title: KYC_STATE_PILLS[move.to as KycApplicationState]?.label ?? move.to,
    description:
      [
        move.reason && reasonWords(move.reason),
        move.providerReason &&
          `In the provider's words: ${move.providerReason}.`,
        byWhom(move),
      ]
        .filter(Boolean)
        .join(' ') || undefined,
    at: move.at,
    tone: toneOf(move.to, index === moves.length - 1),
  }))
}

/** The last move into a state, if there is one. */
const lastMoveTo = (moves: readonly KycApplicationMove[], state: string) =>
  moves.findLast((move) => move.to === state)

/** Where the application stands, by whom and why, for the top of its page. */
function standingOf({ application, timeline }: KycApplicationDetail): string {
  if (application.state === 'in_review') {
    const came = lastMoveTo(timeline, 'in_review')
    // First what they said of themselves, whatever the provider found
    const reasons = new Set([
      application.answers.politicallyExposed &&
        APPLICATION_REASONS.declared_exposed,
      came?.reason,
    ])
    return [
      ...[...reasons].map((reason) =>
        reason === APPLICATION_REASONS.declared_exposed &&
        !application.answers.politicallyExposed
          ? 'They first said that they are politically exposed, and later that they are not.'
          : reason && reasonWords(reason)
      ),
      `It has waited since ${formatTime(came?.at ?? application.updatedAt)}.`,
    ]
      .filter(Boolean)
      .join(' ')
  }
  const move = lastMoveTo(timeline, application.state)
  if (!move) return `Applied ${formatTime(application.createdAt)}.`
  const who =
    move.actor.type === 'operator'
      ? (move.actor.name ?? move.actor.id ?? 'a member of staff')
      : 'the provider'
  const when = formatTime(move.at)

  switch (application.state) {
    case 'approved':
      return `Approved by ${who}, ${when}. The customer is verified.`
    case 'rejected': {
      const reason = application.outcomeReason
      const told =
        reason &&
        isDeclineReason(reason) &&
        DECLINE_REASONS[reason].shownToCustomer
      return [
        `Rejected by ${who}, ${when}.`,
        reason && reasonWords(reason),
        application.retryAllowed
          ? 'They can apply again.'
          : 'They cannot apply again.',
        told
          ? 'The customer is told this reason.'
          : 'The customer is not told why.',
      ]
        .filter(Boolean)
        .join(' ')
    }
    case 'expired':
      return `The check ran out of time, ${when}. A new application may follow.`
    default:
      return `Applied ${formatTime(application.createdAt)}.`
  }
}

/** What the person said, for the reviewer to weigh. */
function Answers({ detail }: { detail: KycApplicationDetail }) {
  const { answers } = detail.application
  return (
    <Section title="The answers">
      <Facts>
        <Fact label="Lives in">
          {label<ResidenceCountry>(
            RESIDENCE_COUNTRY_LABELS,
            answers.residenceCountry
          )}
        </Fact>
        <Fact label="Employment">
          {label<EmploymentStatus>(
            EMPLOYMENT_STATUS_LABELS,
            answers.employmentStatus
          )}
        </Fact>
        <Fact label="Money comes from">
          {label<SourceOfFunds>(SOURCE_OF_FUNDS_LABELS, answers.sourceOfFunds)}
        </Fact>
        <Fact label="Moves each month">
          {label<ExpectedActivity>(
            EXPECTED_ACTIVITY_LABELS,
            answers.expectedActivity,
            'Not asked'
          )}
        </Fact>
        <Fact label="Politically exposed">
          {answers.politicallyExposed === null ? (
            'Not answered'
          ) : answers.politicallyExposed ? (
            // The one answer a reviewer must not read past
            <span className="flex flex-wrap items-center gap-2">
              <Badge tone="warning" size="sm">
                Yes
              </Badge>
              <span className="text-fg-muted">
                A politically exposed person calls for a closer look.
              </span>
            </span>
          ) : (
            'No'
          )}
        </Fact>
      </Facts>
    </Section>
  )
}

/** What the provider said, in words where its code has them. */
function Findings({ detail }: { detail: KycApplicationDetail }) {
  const { application, timeline } = detail
  const referred = lastMoveTo(timeline, 'in_review')
  return (
    <Section title="What the provider found">
      <Facts>
        {referred?.reason === APPLICATION_REASONS.declared_exposed ? (
          <Fact label="Result">The check passed.</Fact>
        ) : (
          <Fact label="Why it is here">
            {referred?.reason
              ? reasonWords(referred.reason)
              : 'It did not come to a reviewer.'}
          </Fact>
        )}
        <Fact label="In its own words">{referred?.providerReason}</Fact>
        {application.outcomeReason && (
          <Fact label="Outcome">{reasonWords(application.outcomeReason)}</Fact>
        )}
      </Facts>
    </Section>
  )
}

function KycView({ detail }: { detail: KycApplicationDetail }) {
  const { application, timeline } = detail
  const headingId = useId()
  // The buttons stay on the page after one was pressed, with the answer
  const inReview = application.state === 'in_review'
  const [wasInReview, setWasInReview] = useState(inReview)
  if (inReview && !wasInReview) setWasInReview(true)

  return (
    <>
      <RecordHeader
        title="Identity review"
        owner={{
          id: application.customerId,
          name: applicantName(application),
        }}
        status={<StatusPill {...KYC_STATE_PILLS[application.state]} />}
      >
        {standingOf(detail)}
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <CustomerCard
              customer={{
                id: application.customerId,
                name: application.applicant.name,
                email: application.applicant.email,
              }}
            />
            <Section title="Check">
              <Facts>
                <Fact label="Reference">
                  {application.providerReference ? (
                    <ShortId
                      value={application.providerReference}
                      label="provider's reference"
                    />
                  ) : (
                    'Not sent yet'
                  )}
                </Fact>
                <Fact label="Sent">{times(application.submissions)}</Fact>
                <Fact label="Applied" at={application.createdAt} />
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
            <KycActions detail={detail} headingId={headingId} />
          </ActionsSection>
        )}
        <Answers detail={detail} />
        <Findings detail={detail} />
      </RecordLayout>
    </>
  )
}

/**
 * One identity application, with what a reviewer needs to decide it: the
 * decision first, then the answers the person gave and what the provider
 * found, then every move and the audit trail. Approve and Reject are each
 * closed with their reason when the server would refuse them.
 */
export function KycDetail({ applicationId }: { applicationId: string }) {
  const detail = useQuery(kycApplicationQueryOptions(applicationId))
  return (
    <RecordPage
      back={{ href: '/ops/kyc', label: 'All identity reviews' }}
      noun="application"
      query={detail}
    >
      {(data) => <KycView detail={data} />}
    </RecordPage>
  )
}
