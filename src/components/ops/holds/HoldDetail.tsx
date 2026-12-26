'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId, type ReactNode } from 'react'

import {
  AmountDisplay,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ContentState,
  InfoList,
  InfoRow,
  ShortId,
  Skeleton,
  StatusPill,
  Timeline,
  Typography,
} from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { providerMatchLabel } from '~domain/compliance/hold-details'
import { houseRuleLabel } from '~domain/compliance/rules'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import { holdCustomer } from './hold-words'
import { HoldActions } from './HoldActions'
import {
  amountDisplayOf,
  COUNTERPARTY_KIND_LABELS,
  DIRECTION_LABELS,
  formatTime,
  HOLD_STATE_PILLS,
  holdQueryOptions,
  type Hold,
} from './holds-query'
import { Code } from '~components/ops/Code'
import { TEXT_LINK } from '~components/ops/text-link'

const SUBJECT_LABELS = { transfer: 'Transfer' } as const

/** What the held movement is, for the heading. */
const MOVEMENT_TITLES = { out: 'Withdrawal of', in: 'Deposit of' } as const

const CUSTOMER_STATUS_LABELS = {
  active: 'Active',
  restricted: 'Restricted',
  closed: 'Closed',
} as const

/** `listedAs` as `listed as`, and `matched` as `matched`. */
const words = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()

const capitalised = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

type DetailRow = { label: string; text: string }

/** One value as text: null as None, a known rule or match in words. */
function textOf(key: string, value: unknown): string {
  if (value === null) return 'None'
  if (key === 'rule' && typeof value === 'string') {
    return houseRuleLabel(value) ?? value
  }
  if (key === 'matched' && typeof value === 'string') {
    return providerMatchLabel(value) ?? value
  }
  return String(value)
}

/** The rows of one value, under the label given. */
function rowsOf(label: string, key: string, value: unknown): DetailRow[] {
  if (isRecord(value)) return detailRows(value, label)
  if (Array.isArray(value)) {
    // A list of plain values reads well on one row. A list that holds
    // objects or lists becomes a group of rows per item, numbered
    if (!value.some((item) => typeof item === 'object' && item !== null)) {
      return [
        { label, text: value.map((item) => textOf(key, item)).join(', ') },
      ]
    }
    return value.flatMap((item, index) =>
      rowsOf(`${label} ${index + 1}`, key, item)
    )
  }
  return [{ label, text: textOf(key, value) }]
}

/**
 * The details of a hold as labelled rows. A nested object becomes one
 * row per value, with its name in front of the label (`Provider listed
 * as`). A list of objects becomes a group of rows per item, numbered
 * (`Provider hits 1 list`). A house rule is named in words, and any
 * other value that is not text is written as it reads.
 */
export function detailRows(
  details: Record<string, unknown>,
  prefix = ''
): DetailRow[] {
  return Object.entries(details).flatMap(([key, value]) =>
    rowsOf(
      prefix ? `${prefix} ${words(key)}` : capitalised(words(key)),
      key,
      value
    )
  )
}

/**
 * A value that may hold a long run with no spaces, such as JSON or an
 * email address. It breaks anywhere rather than widen a phone screen.
 */
function Wrapping({ children }: { children: ReactNode }) {
  return <span className="[overflow-wrap:anywhere]">{children}</span>
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle as="h2">{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

function HoldView({ hold }: { hold: Hold }) {
  const pill = HOLD_STATE_PILLS[hold.state]
  const details = detailRows(hold.details)
  const headingId = useId()

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Typography variant="h2" as="h1" className="[overflow-wrap:anywhere]">
            {MOVEMENT_TITLES[hold.direction]}{' '}
            <AmountDisplay
              value={hold.amount}
              {...amountDisplayOf(hold.asset)}
            />
            {`, ${holdCustomer(hold)}`}
          </Typography>
          <StatusPill status={pill.status} label={pill.label} />
        </div>
        <Typography tone="muted">
          {hold.reasonLabel}. {hold.reasonMeaning}
        </Typography>
      </div>

      <ActionsSection title="Decision" headingId={headingId}>
        {hold.decision ? (
          <InfoList className="mb-4">
            <InfoRow
              label="Decided by"
              value={hold.decision.by.name ?? hold.decision.by.id}
            />
            <InfoRow label="When" value={formatTime(hold.decision.at)} />
            {hold.decision.noteLabel && (
              <InfoRow label="Why" value={hold.decision.noteLabel} />
            )}
          </InfoList>
        ) : null}
        <HoldActions hold={hold} headingId={headingId} />
      </ActionsSection>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Section title="The movement">
          <InfoList>
            <InfoRow
              label="Amount"
              numeric
              value={
                <AmountDisplay
                  value={hold.amount}
                  {...amountDisplayOf(hold.asset)}
                />
              }
            />
            <InfoRow
              label="Direction"
              value={DIRECTION_LABELS[hold.direction]}
            />
            <InfoRow
              label="Other side"
              value={
                <Wrapping>
                  {hold.counterparty
                    ? `${COUNTERPARTY_KIND_LABELS[hold.counterparty.kind]} ${hold.counterparty.reference}`
                    : 'None named'}
                </Wrapping>
              }
            />
            <InfoRow
              label={SUBJECT_LABELS[hold.subject.type]}
              value={
                // The record the hold is on, with its history and postings
                <span className="inline-flex flex-wrap items-center justify-end gap-x-2">
                  <Link
                    href={`/ops/transfers/${hold.subject.id}`}
                    className={TEXT_LINK}
                  >
                    Open the transfer
                  </Link>
                  <ShortId value={hold.subject.id} label="transfer id" />
                </span>
              }
            />
            <InfoRow label="Held since" value={formatTime(hold.openedAt)} />
          </InfoList>
        </Section>

        <Section title="Customer">
          <InfoList>
            {hold.customer.businessName && (
              <InfoRow
                label="Business"
                value={<Wrapping>{hold.customer.businessName}</Wrapping>}
              />
            )}
            <InfoRow
              label="Name"
              value={<Wrapping>{hold.customer.name ?? 'Unknown'}</Wrapping>}
            />
            <InfoRow
              label="Email"
              value={<Wrapping>{hold.customer.email ?? 'Unknown'}</Wrapping>}
            />
            <InfoRow
              label="Account"
              value={CUSTOMER_STATUS_LABELS[hold.customer.status]}
            />
            <InfoRow
              label="Identity"
              value={hold.customer.verified ? 'Verified' : 'Not verified'}
            />
          </InfoList>
        </Section>

        <Section title="What the check found">
          <InfoList>
            <InfoRow
              label="Reason"
              value={
                <>
                  {hold.reasonLabel}
                  <Code className="block text-caption text-fg-muted">
                    {hold.reason}
                  </Code>
                </>
              }
            />
            <InfoRow
              label="Provider reference"
              value={
                hold.providerReference ? (
                  <ShortId
                    value={hold.providerReference}
                    label="provider's reference"
                  />
                ) : (
                  'None: the provider could not check it'
                )
              }
            />
            {details.map(({ label, text }) => (
              <InfoRow
                key={label}
                label={label}
                value={<Wrapping>{text}</Wrapping>}
              />
            ))}
          </InfoList>
        </Section>
      </div>

      <Section title="Timeline">
        <Timeline steps={hold.timeline} />
      </Section>

      <AuditTrail trail={hold.auditTrail} />
    </div>
  )
}

/**
 * One hold: what is held and whose it is, with its state, then the
 * decision, then what matters for it (the movement as it was screened, the
 * customer and what the check found), then the past: the moves so far and
 * the audit trail. Release and Reject are under the decision, each closed
 * with its reason when the server would refuse it.
 */
export function HoldDetail({ holdId }: { holdId: string }) {
  const hold = useQuery(holdQueryOptions(holdId))
  const missing = isApiError(hold.error) && hold.error.status === 404

  return (
    <div className="flex flex-col gap-4">
      <Link
        href="/ops/holds"
        className="self-start rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
      >
        All holds
      </Link>
      {/* A load that failed with a hold on screen keeps the hold */}
      {hold.isError && hold.data && (
        <Typography variant="body-sm" tone="muted">
          This hold could not be loaded again. It is shown as it was when it
          last loaded.
        </Typography>
      )}
      <ContentState
        status={
          hold.isPending ? 'loading' : showsLoadError(hold) ? 'error' : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the hold"
        loading={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
        error={{
          title: missing ? 'There is no such hold' : 'The hold did not load',
          description: missing
            ? 'Check the link, or go back to the list.'
            : errorMessage(hold.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void hold.refetch(),
        }}
      >
        {hold.data && <HoldView hold={hold.data} />}
      </ContentState>
    </div>
  )
}
