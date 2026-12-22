'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'

import {
  AmountDisplay,
  ContentState,
  InfoList,
  InfoRow,
  Skeleton,
  StatusPill,
  Timeline,
  Typography,
} from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { amountDisplayOf, formatTime } from '~components/ops/holds/holds-query'
import { Section } from '~components/ops/orders/record-parts'
import { TEXT_LINK } from '~components/ops/text-link'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { ApprovalActions } from './ApprovalActions'
import {
  APPROVAL_PILLS,
  approvalQueryOptions,
  subjectLink,
  type Approval,
} from './approvals-query'

/** A link that stands alone is underlined on hover only (text-link.ts). */
const BACK_LINK =
  'self-start rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

/** What became of a request that ended, in one sentence. */
function endingOf(approval: Approval): string {
  const by = approval.closedBy
    ? (approval.closedBy.name ?? approval.closedBy.id)
    : null
  switch (approval.state) {
    case 'approved':
      return `${by} approved it, and it is done.`
    case 'declined':
      return `${by} declined it. Nothing was changed.`
    case 'withdrawn':
      return `${by} took it back. Nothing was changed.`
    default:
      return approval.lapseReason === 'EXPIRED'
        ? 'Nobody decided in time. Nothing was changed.'
        : 'The record changed before anyone approved it, so the request ended.'
  }
}

function ApprovalView({ approval }: { approval: Approval }) {
  const headingId = useId()
  const link = subjectLink(approval.subject)
  const pending = approval.state === 'pending'
  const { about } = approval

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <Typography variant="h2" as="h1">
          {approval.title}
        </Typography>
        <StatusPill {...APPROVAL_PILLS[approval.state]} />
      </div>

      <Section title="What was asked for">
        <div className="flex flex-col gap-4">
          <InfoList>
            {approval.amount && approval.asset && (
              <InfoRow
                label="Amount"
                numeric
                emphasis
                value={
                  <AmountDisplay
                    value={approval.amount}
                    {...amountDisplayOf(approval.asset)}
                  />
                }
              />
            )}
            <InfoRow
              label={approval.action === 'role.grant' ? 'User' : 'Customer'}
              value={
                <span className="[overflow-wrap:anywhere]">
                  {about.name ?? about.userId}
                  {about.email && ` (${about.email})`}
                </span>
              }
            />
            <InfoRow
              label="Asked for by"
              value={approval.requestedBy.name ?? approval.requestedBy.id}
            />
            <InfoRow
              label="Why"
              value={approval.noteLabel ?? 'This action takes no reason'}
            />
            <InfoRow label="Asked" value={formatTime(approval.requestedAt)} />
            {pending && (
              <InfoRow
                label="Waits until"
                value={formatTime(approval.expiresAt)}
              />
            )}
          </InfoList>
          {link && (
            <Link
              href={link.href}
              className={`self-start text-body-sm ${TEXT_LINK}`}
            >
              {link.label}
            </Link>
          )}
        </div>
      </Section>

      <ActionsSection
        title={pending ? 'What approving does' : 'How it ended'}
        headingId={headingId}
      >
        <div className="flex flex-col gap-4">
          <p className="text-body-sm text-fg">
            {pending ? approval.effect : endingOf(approval)}
          </p>
          {pending && approval.warning && (
            <p className="rounded-control border border-warning-100 bg-warning-10 px-4 py-3 text-body-sm text-warning-100">
              {approval.warning}
            </p>
          )}
          {!approval.someoneCanApprove && (
            <p className="rounded-control border border-warning-100 bg-warning-10 px-4 py-3 text-body-sm text-warning-100">
              Nobody else can approve this now. It waits until someone else has
              the reviewer or admin role, or until its time runs out.
            </p>
          )}
          <ApprovalActions approval={approval} headingId={headingId} />
        </div>
      </ActionsSection>

      <Section title="Timeline">
        <Timeline steps={approval.timeline} />
      </Section>
      <AuditTrail trail={approval.auditTrail} />
    </div>
  )
}

/** One request: who asked, for what, and what approving it does. */
export function ApprovalDetail({ approvalId }: { approvalId: string }) {
  const approval = useQuery(approvalQueryOptions(approvalId))
  const missing = isApiError(approval.error) && approval.error.status === 404
  return (
    <div className="flex flex-col gap-4">
      <Link href="/ops/approvals" className={BACK_LINK}>
        All requests
      </Link>
      {approval.isError && approval.data && (
        <Typography variant="body-sm" tone="muted">
          This request could not be loaded again. It is shown as it was when it
          last loaded.
        </Typography>
      )}
      <ContentState
        status={
          approval.isPending
            ? 'loading'
            : showsLoadError(approval)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the request"
        loading={<Skeleton className="h-60 w-full" />}
        error={{
          title: missing
            ? 'There is no such request'
            : 'The request did not load',
          description: missing
            ? 'Check the link, or go back to the list.'
            : errorMessage(approval.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void approval.refetch(),
        }}
      >
        {approval.data && <ApprovalView approval={approval.data} />}
      </ContentState>
    </div>
  )
}
