'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId, type ReactNode } from 'react'

import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ContentState,
  InfoList,
  InfoRow,
  Skeleton,
  StatusPill,
  Timeline,
  type TimelineStep,
  Typography,
} from '@acme/ui'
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
  DECLINE_REASONS,
  isDeclineReason,
} from '~domain/onboarding/application'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { formatTime } from '~components/ops/holds/holds-query'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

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
import { Code } from '~components/ops/Code'

/** A value that may hold a long run with no spaces, such as an email. */
function Wrapping({ children }: { children: ReactNode }) {
  return <span className="[overflow-wrap:anywhere]">{children}</span>
}

/** A card with a heading, named by it for screen readers. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  const headingId = useId()
  return (
    <Card role="region" aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle as="h2" id={headingId}>
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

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

/** What was decided, by whom, and what it means for the person. */
function DecisionWords({ detail }: { detail: KycApplicationDetail }) {
  const { application, timeline } = detail
  const move = lastMoveTo(timeline, application.state)
  if (!move) return null
  const who =
    move.actor.type === 'operator'
      ? (move.actor.name ?? move.actor.id ?? 'a member of staff')
      : 'the provider'
  const when = formatTime(move.at)

  if (application.state === 'approved') {
    return (
      <p className="text-body-sm text-fg">
        Approved by {who}, {when}. The customer is verified.
      </p>
    )
  }
  if (application.state === 'rejected') {
    const reason = application.outcomeReason
    const told =
      reason &&
      isDeclineReason(reason) &&
      DECLINE_REASONS[reason].shownToCustomer
    return (
      <p className="text-body-sm text-fg">
        Rejected by {who}, {when}. {reason ? reasonWords(reason) : ''}{' '}
        {application.retryAllowed
          ? 'They can apply again.'
          : 'They cannot apply again.'}{' '}
        {told
          ? 'The customer is told this reason.'
          : 'The customer is not told why.'}
      </p>
    )
  }
  if (application.state === 'expired') {
    return (
      <p className="text-body-sm text-fg">
        The check ran out of time, {when}. A new application may follow.
      </p>
    )
  }
  return null
}

function KycView({ detail }: { detail: KycApplicationDetail }) {
  const { application, timeline } = detail
  const pill = KYC_STATE_PILLS[application.state]
  const headingId = useId()
  const referred = lastMoveTo(timeline, 'in_review')
  const { answers } = application

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Typography variant="h2" as="h1" className="[overflow-wrap:anywhere]">
            {applicantName(application)}
          </Typography>
          <StatusPill status={pill.status} label={pill.label} />
        </div>
        <Typography tone="muted">
          {application.state === 'in_review'
            ? `Waiting for a reviewer since ${formatTime(application.updatedAt)}.`
            : `Applied ${formatTime(application.createdAt)}.`}
        </Typography>
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Section title="What the provider found">
          <InfoList>
            <InfoRow
              label="Why it is here"
              value={
                referred?.reason
                  ? reasonWords(referred.reason)
                  : 'It did not come to a reviewer.'
              }
            />
            {referred?.providerReason && (
              <InfoRow
                label="In the provider's words"
                value={<Wrapping>{referred.providerReason}</Wrapping>}
              />
            )}
            {application.outcomeReason && (
              <InfoRow
                label="Outcome"
                value={reasonWords(application.outcomeReason)}
              />
            )}
            <InfoRow
              label="Provider reference"
              value={
                application.providerReference ? (
                  <Code>{application.providerReference}</Code>
                ) : (
                  'None yet'
                )
              }
            />
            <InfoRow
              label="Times sent"
              value={String(application.submissions)}
            />
          </InfoList>
        </Section>

        <Section title="The answers">
          <InfoList>
            <InfoRow
              label="Lives in"
              value={label<ResidenceCountry>(
                RESIDENCE_COUNTRY_LABELS,
                answers.residenceCountry
              )}
            />
            <InfoRow
              label="Employment"
              value={label<EmploymentStatus>(
                EMPLOYMENT_STATUS_LABELS,
                answers.employmentStatus
              )}
            />
            <InfoRow
              label="Money comes from"
              value={label<SourceOfFunds>(
                SOURCE_OF_FUNDS_LABELS,
                answers.sourceOfFunds
              )}
            />
            <InfoRow
              label="Politically exposed"
              value={
                answers.politicallyExposed === null ? (
                  'Not answered'
                ) : answers.politicallyExposed ? (
                  // The one answer a reviewer must not read past
                  <span className="flex flex-col items-end gap-1">
                    <Badge tone="warning">Yes</Badge>
                    <span className="text-caption text-fg-muted">
                      A politically exposed person calls for a closer look.
                    </span>
                  </span>
                ) : (
                  'No'
                )
              }
            />
            <InfoRow
              label="Expects to move each month"
              value={label<ExpectedActivity>(
                EXPECTED_ACTIVITY_LABELS,
                answers.expectedActivity,
                'Not asked'
              )}
            />
          </InfoList>
        </Section>

        <Section title="Applicant">
          <InfoList>
            <InfoRow
              label="Name"
              value={
                <Wrapping>{application.applicant.name ?? 'Unknown'}</Wrapping>
              }
            />
            <InfoRow
              label="Email"
              value={
                <Wrapping>{application.applicant.email ?? 'Unknown'}</Wrapping>
              }
            />
            <InfoRow
              label="Application"
              value={<Code>{application.id}</Code>}
            />
          </InfoList>
        </Section>
      </div>

      <ActionsSection title="Decision" headingId={headingId}>
        <div className="flex flex-col gap-4">
          <DecisionWords detail={detail} />
          <KycActions detail={detail} headingId={headingId} />
        </div>
      </ActionsSection>

      <Section title="Timeline">
        <Timeline steps={stepsOf(timeline)} />
      </Section>

      <AuditTrail trail={detail.auditTrail} />
    </div>
  )
}

/**
 * One identity application, with what a reviewer needs to decide it:
 * what the provider found in words, the answers the person gave and
 * who applied, then the decision, every move and the audit trail.
 * Approve and Reject are under the decision, each closed with its
 * reason when the server would refuse it.
 */
export function KycDetail({ applicationId }: { applicationId: string }) {
  const detail = useQuery(kycApplicationQueryOptions(applicationId))
  const missing = isApiError(detail.error) && detail.error.status === 404

  return (
    <div className="flex flex-col gap-4">
      <Link
        href="/ops/kyc"
        className="self-start rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        All identity reviews
      </Link>
      {/* A load that failed with an application on screen keeps it */}
      {detail.isError && detail.data && (
        <Typography variant="body-sm" tone="muted">
          This application could not be loaded again. It is shown as it was when
          it last loaded.
        </Typography>
      )}
      <ContentState
        status={
          detail.isPending
            ? 'loading'
            : showsLoadError(detail)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the application"
        loading={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
        error={{
          title: missing
            ? 'There is no such application'
            : 'The application did not load',
          description: missing
            ? 'Check the link, or go back to the list.'
            : errorMessage(detail.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void detail.refetch(),
        }}
      >
        {detail.data && <KycView detail={detail.data} />}
      </ContentState>
    </div>
  )
}
