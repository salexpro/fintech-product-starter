'use client'

import { useQuery } from '@tanstack/react-query'
import { useId, useState, type ReactNode } from 'react'

import { AmountDisplay, ShortId, StatusPill, Timeline } from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { amountDisplayOf } from '~components/ops/format'
import {
  CustomerCard,
  namedCustomer,
} from '~components/ops/record/CustomerCard'
import {
  Fact,
  Facts,
  MoreLink,
  Notice,
  Section,
} from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { CheckFound } from '~components/ops/holds/CheckFound'
import { customerTransfersHref } from '~components/ops/transfers/transfers-query'

import { ApprovalActions } from './ApprovalActions'
import {
  APPROVAL_PILLS,
  approvalQueryOptions,
  joinsAmount,
  subjectLink,
  type Approval,
} from './approvals-query'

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

/** "Release a hold of $410.66", or only what it is where no money moves. */
function titleOf({ action, title, amount, asset }: Approval): ReactNode {
  if (amount === null || asset === null) return title
  return (
    <>
      {title} {joinsAmount(action)}{' '}
      <AmountDisplay value={amount} {...amountDisplayOf(asset)} />
    </>
  )
}

function ApprovalView({ approval }: { approval: Approval }) {
  const headingId = useId()
  const link = subjectLink(approval.subject)
  const pending = approval.state === 'pending'
  // The buttons stay on the page after one was pressed, with the answer
  const [wasPending] = useState(pending)
  const { about, aboutName, customerId } = approval
  const asker = approval.requestedBy.name ?? approval.requestedBy.id

  return (
    <>
      <RecordHeader
        title={titleOf(approval)}
        owner={
          customerId === null ? undefined : { id: customerId, name: aboutName }
        }
        status={<StatusPill {...APPROVAL_PILLS[approval.state]} />}
      >
        {pending ? `${asker} asked for a second person.` : endingOf(approval)}
      </RecordHeader>
      <RecordLayout
        aside={
          customerId === null ? (
            <Section title="User">
              <Facts>
                <Fact label="Name">{aboutName ?? about.userId}</Fact>
                <Fact label="Email">{about.email}</Fact>
              </Facts>
            </Section>
          ) : (
            <CustomerCard
              customer={namedCustomer(
                { id: customerId, name: about.name, email: about.email },
                aboutName
              )}
              more={{
                href: customerTransfersHref(customerId),
                label: 'All their transfers',
              }}
            />
          )
        }
        past={
          <>
            <Section title="Timeline">
              <Timeline steps={approval.timeline} />
            </Section>
            <AuditTrail trail={approval.auditTrail} />
          </>
        }
      >
        {wasPending && (
          <ActionsSection title="Decision" headingId={headingId}>
            {pending && (
              <p className="text-body-sm text-fg">{approval.effect}</p>
            )}
            {pending && approval.warning && (
              <Notice tone="warning">{approval.warning}</Notice>
            )}
            {!approval.someoneCanApprove && (
              <Notice tone="warning">
                Nobody else can approve this now. It waits until someone else
                has the reviewer or admin role, or until its time runs out.
              </Notice>
            )}
            <ApprovalActions approval={approval} headingId={headingId} />
          </ActionsSection>
        )}
        <Section title="What was asked for">
          <Facts>
            <Fact label="Asked for by">{asker}</Fact>
            <Fact label="Why">{approval.noteLabel}</Fact>
            <Fact label="Asked" at={approval.requestedAt} />
            <Fact
              label={pending ? 'Waits until' : 'Ended'}
              at={pending ? approval.expiresAt : approval.closedAt}
            />
            <Fact label="Request id">
              <ShortId value={approval.id} label="request id" />
            </Fact>
          </Facts>
          {approval.because && (
            <p className="text-body-sm text-fg-muted">{approval.because}</p>
          )}
          {link && <MoreLink href={link.href}>{link.label}</MoreLink>}
        </Section>
        {approval.hold && (
          <CheckFound finding={approval.hold} customerName={aboutName} />
        )}
      </RecordLayout>
    </>
  )
}

/** One request: who asked, for what, and what approving it does. */
export function ApprovalDetail({ approvalId }: { approvalId: string }) {
  const approval = useQuery(approvalQueryOptions(approvalId))
  return (
    <RecordPage
      back={{ href: '/ops/approvals', label: 'All requests' }}
      noun="request"
      query={approval}
    >
      {(data) => <ApprovalView approval={data} />}
    </RecordPage>
  )
}
