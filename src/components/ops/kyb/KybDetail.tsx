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
  Typography,
  type TimelineStep,
} from '@acme/ui'
import { CompanyFacts, PersonFacts } from '~components/business/BusinessRecord'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { Code } from '~components/ops/Code'
import { formatTime } from '~components/ops/holds/holds-query'
import { formatShare, NO_OWNER_REASON_LABELS } from '~domain/business/details'
import { REVIEW_FLAGS } from '~domain/business/parties'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import {
  KYB_STATE_PILLS,
  kybApplicationQueryOptions,
  kybReasonWords,
  type KybApplicationDetail,
  type KybApplicationMove,
  type KybApplicationState,
} from './kyb-query'
import { KybActions } from './KybActions'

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

type Finding = KybApplicationDetail['application']['companyFinding']

const OUTCOMES = {
  clear: { tone: 'success', label: 'Clear' },
  refer: { tone: 'warning', label: 'Look closer' },
  failed: { tone: 'danger', label: 'Failed' },
} as const

const FindingBadge = ({ finding }: { finding: Finding }) =>
  finding ? (
    <Badge tone={OUTCOMES[finding.outcome].tone}>
      {OUTCOMES[finding.outcome].label}
    </Badge>
  ) : (
    <Badge tone="neutral">Not checked yet</Badge>
  )

const FindingWords = ({ finding }: { finding: Finding }) =>
  finding?.reason ? (
    <p className="text-body-sm text-fg">{kybReasonWords(finding.reason)}</p>
  ) : null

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

/** What was decided, by whom, and what it means for the business. */
function DecisionWords({ detail }: { detail: KybApplicationDetail }) {
  const { application, timeline } = detail
  const move = timeline.at(-1)
  if (!move || move.actor.type !== 'operator') return null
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
  return words ? <p className="text-body-sm text-fg">{words}</p> : null
}

function KybView({
  detail,
  demo,
}: {
  detail: KybApplicationDetail
  demo: boolean
}) {
  const { application, timeline, changes } = detail
  const pill = KYB_STATE_PILLS[application.state]
  const headingId = useId()

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Typography variant="h2" as="h1" className="[overflow-wrap:anywhere]">
            {application.legalName ?? 'A business with no name on file'}
          </Typography>
          <StatusPill status={pill.status} label={pill.label} />
        </div>
        <Typography tone="muted">
          {application.state === 'in_review'
            ? `Waiting for a reviewer since ${formatTime(application.updatedAt)}.`
            : `Applied ${formatTime(application.createdAt)}.`}
          {application.purgedAt &&
            ` The names were removed ${formatTime(application.purgedAt)}, when their time was up.`}
        </Typography>
      </div>

      <Section title="What to look at">
        <LookAt detail={detail} />
      </Section>
      {changes && <Changes changes={changes} />}

      <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2">
        <Section title="The company">
          {application.company ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <FindingBadge finding={application.companyFinding} />
              </div>
              <FindingWords finding={application.companyFinding} />
              <CompanyFacts company={application.company} />
            </>
          ) : (
            <p className="text-body-sm text-fg-muted">No company is on file.</p>
          )}
        </Section>

        <Section title="The application">
          <InfoList>
            <InfoRow
              label="Applicant"
              value={
                <span className="[overflow-wrap:anywhere]">
                  {application.applicant.name ?? 'Unknown'}
                </span>
              }
            />
            <InfoRow
              label="Email"
              value={
                <span className="[overflow-wrap:anywhere]">
                  {application.applicant.email ?? 'Unknown'}
                </span>
              }
            />
            <InfoRow
              label="Owner from"
              value={
                application.thresholdBps === null
                  ? 'Not sent yet'
                  : formatShare(application.thresholdBps)
              }
            />
            {application.noOwnerReason && (
              <InfoRow
                label="Why no owner is named"
                value={NO_OWNER_REASON_LABELS[application.noOwnerReason]}
              />
            )}
            <InfoRow
              label="Times sent"
              value={String(application.submissions)}
            />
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
              label="Application"
              value={<Code>{application.id}</Code>}
            />
          </InfoList>
        </Section>
      </div>

      <Section title="The people behind it">
        {application.people.length > 0 ? (
          <div className="flex flex-col divide-y divide-border">
            {application.people.map((person) => (
              <PersonFacts
                key={person.id}
                person={person}
                badges={
                  <>
                    <FindingBadge finding={person.finding} />
                    {person.isOwner && <Badge tone="brand">Owner</Badge>}
                  </>
                }
              >
                <FindingWords finding={person.finding} />
              </PersonFacts>
            ))}
          </div>
        ) : (
          <p className="text-body-sm text-fg-muted">Nobody is on file.</p>
        )}
      </Section>

      <ActionsSection title="Decision" headingId={headingId}>
        <div className="flex flex-col gap-4">
          <DecisionWords detail={detail} />
          <KybActions detail={detail} headingId={headingId} demo={demo} />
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
 * One business application, with what a reviewer needs to decide it:
 * what to look at first, what changed since the last sending, the
 * company and the people with what the checks found, then the decision,
 * every move and the audit trail.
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
  const missing = isApiError(detail.error) && detail.error.status === 404

  return (
    <div className="flex flex-col gap-4">
      <Link
        href="/ops/kyb"
        className="self-start rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        All business reviews
      </Link>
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
        {detail.data && <KybView detail={detail.data} demo={demo} />}
      </ContentState>
    </div>
  )
}
