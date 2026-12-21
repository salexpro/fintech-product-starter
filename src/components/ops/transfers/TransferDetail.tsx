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
  Skeleton,
  StatusPill,
  Timeline,
  Typography,
} from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { transferReasonLabel } from '~domain/transfers/ops-gate'
import { amountDisplayOf, formatTime } from '~components/ops/holds/holds-query'
import { errorMessage, isApiError } from '~lib/api/errors'
import {
  pollInterval,
  showsLoadError,
  stopOnClientError,
} from '~lib/api/polling'

import { TransferActions } from './TransferActions'
import { TransferEvents, TransferPostings } from './TransferRecords'
import {
  CUSTOMER_STATUS_LABELS,
  KIND_LABELS,
  lastMoveOf,
  movesByItself,
  RAIL_LABELS,
  TRANSFER_STATE_PILLS,
  transferQueryOptions,
  type OpsTransfer,
} from './transfers-query'
import { Code } from '~components/ops/Code'

const LINK =
  'rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

const COUNTERPARTY_LABELS = {
  bank_account: 'Bank account',
  chain_address: 'Address',
} as const

const HOLD_STATE_LABELS = {
  open: 'Open',
  released: 'Released',
  rejected: 'Rejected',
} as const

/**
 * A value that may hold a long run with no spaces, such as an id or an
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

const amountOf = (transfer: OpsTransfer) => (
  <AmountDisplay value={transfer.amount} {...amountDisplayOf(transfer.asset)} />
)

function Facts({ transfer }: { transfer: OpsTransfer }) {
  const { counterparty } = transfer
  return (
    <InfoList>
      <InfoRow label="Amount" numeric value={amountOf(transfer)} />
      <InfoRow
        label="Kind"
        value={`${KIND_LABELS[transfer.kind]}, ${RAIL_LABELS[transfer.rail].toLowerCase()}`}
      />
      <InfoRow
        label="State"
        value={TRANSFER_STATE_PILLS[transfer.state].label}
      />
      <InfoRow
        label={
          counterparty ? COUNTERPARTY_LABELS[counterparty.kind] : 'Account'
        }
        value={
          <Wrapping>
            {counterparty
              ? `${counterparty.label}, ${counterparty.reference}`
              : 'Not known'}
          </Wrapping>
        }
      />
      <InfoRow label="Created" value={formatTime(transfer.createdAt)} />
      {transfer.settledAt && (
        <InfoRow label="Settled" value={formatTime(transfer.settledAt)} />
      )}
      {transfer.completedAt && (
        <InfoRow label="Ended" value={formatTime(transfer.completedAt)} />
      )}
      <InfoRow label="Transfer id" value={<Code>{transfer.id}</Code>} />
    </InfoList>
  )
}

/** Why and since when it is parked, with the facts the park recorded. */
function Park({ park }: { park: NonNullable<OpsTransfer['park']> }) {
  return (
    <InfoList>
      <InfoRow
        label="Parked from"
        value={TRANSFER_STATE_PILLS[park.from].label}
      />
      {park.at && <InfoRow label="Since" value={formatTime(park.at)} />}
      <InfoRow label="Why" value={park.label} />
      {park.attempts !== null && (
        <InfoRow
          label="Tries of the hand-over"
          numeric
          value={String(park.attempts)}
        />
      )}
      {park.checks !== null && (
        <InfoRow
          label="Status checks made"
          numeric
          value={String(park.checks)}
        />
      )}
      {park.returnReason && (
        <InfoRow
          label="Reason the bank gave"
          value={transferReasonLabel(park.returnReason) ?? park.returnReason}
        />
      )}
      {park.because && (
        <InfoRow
          label="The payout check said"
          value={<Wrapping>{park.because}</Wrapping>}
        />
      )}
      {park.providerMayHave !== null && (
        <InfoRow
          label="The provider may have it"
          value={park.providerMayHave ? 'Yes' : 'No'}
        />
      )}
    </InfoList>
  )
}

function Provider({ transfer }: { transfer: OpsTransfer }) {
  return (
    <InfoList>
      <InfoRow
        label="Reference"
        value={
          transfer.providerReference ? (
            <Code>{transfer.providerReference}</Code>
          ) : (
            'None: the provider never gave one'
          )
        }
      />
      <InfoRow
        label="Asked under"
        value={<Code>{transfer.providerKey}</Code>}
      />
      <InfoRow label="Status checks" numeric value={String(transfer.attempt)} />
      <InfoRow
        label="Next check"
        value={
          transfer.nextAttemptAt ? formatTime(transfer.nextAttemptAt) : 'None'
        }
      />
      {transfer.state === 'settled' && transfer.nextAttemptAt && (
        // It has ended and is still asked about: say why
        <InfoRow
          label="Why it is still checked"
          value="The bank can still send a settled transfer back. It is asked again until the return window closes."
        />
      )}
      <InfoRow
        label="Sent back by a person"
        numeric
        value={
          transfer.resumes === 0
            ? 'Never'
            : transfer.resumes === 1
              ? 'Once'
              : `${String(transfer.resumes)} times`
        }
      />
    </InfoList>
  )
}

function Customer({ transfer }: { transfer: OpsTransfer }) {
  const { customer } = transfer
  return (
    <div className="flex flex-col gap-4">
      <InfoList>
        {customer.businessName && (
          <InfoRow
            label="Business"
            value={<Wrapping>{customer.businessName}</Wrapping>}
          />
        )}
        <InfoRow
          label="Name"
          value={<Wrapping>{customer.name ?? 'Unknown'}</Wrapping>}
        />
        <InfoRow
          label="Email"
          value={<Wrapping>{customer.email ?? 'Unknown'}</Wrapping>}
        />
        <InfoRow
          label="Account"
          value={CUSTOMER_STATUS_LABELS[customer.status]}
        />
        <InfoRow
          label="Identity"
          value={customer.verified ? 'Verified' : 'Not verified'}
        />
        <InfoRow label="Customer id" value={<Code>{customer.id}</Code>} />
      </InfoList>
      <Link
        href={`/ops/transfers?view=all&customer=${customer.id}`}
        className={`self-start text-body-sm ${LINK}`}
      >
        Every transfer of this customer
      </Link>
    </div>
  )
}

function Hold({ transfer }: { transfer: OpsTransfer }) {
  const { hold } = transfer
  if (!hold) {
    return (
      <Typography variant="body-sm" tone="muted">
        The hold <Code>{transfer.holdId}</Code> could not be read here.
      </Typography>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      <InfoList>
        <InfoRow label="State" value={HOLD_STATE_LABELS[hold.state]} />
        <InfoRow label="Why" value={hold.reasonLabel} />
        <InfoRow label="Held since" value={formatTime(hold.openedAt)} />
      </InfoList>
      <Link
        href={`/ops/holds/${hold.id}`}
        className={`self-start text-body-sm ${LINK}`}
      >
        Open the hold
      </Link>
    </div>
  )
}

function TransferView({ transfer }: { transfer: OpsTransfer }) {
  const pill = TRANSFER_STATE_PILLS[transfer.state]
  const headingId = useId()
  const { park } = transfer

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Typography variant="h2" as="h1">
            {KIND_LABELS[transfer.kind]} of {amountOf(transfer)}
          </Typography>
          <StatusPill status={pill.status} label={pill.label} />
        </div>
        {park ? (
          <Typography tone="muted">
            Parked at {TRANSFER_STATE_PILLS[park.from].label.toLowerCase()}
            {park.at ? ` since ${formatTime(park.at)}` : ''}. {park.label}.{' '}
            {park.meaning}
          </Typography>
        ) : (
          transfer.reasonLabel && (
            <Typography tone="muted">{transfer.reasonLabel}.</Typography>
          )
        )}
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        {park && (
          <Section title="Why it was parked">
            <Park park={park} />
          </Section>
        )}
        <Section title="The transfer">
          <Facts transfer={transfer} />
        </Section>
        <Section title="Customer">
          <Customer transfer={transfer} />
        </Section>
        <Section title="The provider">
          <Provider transfer={transfer} />
        </Section>
        {transfer.holdId && (
          <Section title="Screening hold">
            <Hold transfer={transfer} />
          </Section>
        )}
        {transfer.travelRule && (
          <Section title="Travel Rule">
            <div className="flex flex-col gap-4">
              <InfoList>
                <InfoRow
                  label="Record"
                  value={transfer.travelRule.stateLabel}
                />
              </InfoList>
              <Link
                href={`/ops/travel-rule/${transfer.id}`}
                className={`self-start text-body-sm ${LINK}`}
              >
                Open the Travel Rule record
              </Link>
            </div>
          </Section>
        )}
      </div>

      <ActionsSection title="Resolve" headingId={headingId}>
        <TransferActions transfer={transfer} headingId={headingId} />
      </ActionsSection>

      <Section title="Timeline">
        <Timeline steps={transfer.timeline} />
      </Section>
      <Section title="Postings">
        <TransferPostings postings={transfer.postings} />
      </Section>
      <Section title="Outbox events">
        <TransferEvents events={transfer.events} />
      </Section>
      <AuditTrail trail={transfer.auditTrail} />
    </div>
  )
}

/**
 * One transfer, with what ops needs to understand it: the facts, the
 * customer, why it was parked, its moves, its journals, its audit rows
 * and its events. A parked one can be resolved here, each way out
 * closed with its reason when the server would refuse it.
 */
export function TransferDetail({ transferId }: { transferId: string }) {
  // While it moves by itself the page asks again, as the customer's does,
  // so a send that settles shows its postings without a reload
  const transfer = useQuery({
    ...transferQueryOptions(transferId),
    refetchInterval: (query) => {
      const data = query.state.data
      if (!data || stopOnClientError(query.state.error)) return false
      return pollInterval({
        isFinal: !movesByItself(data),
        lastChangedAt: lastMoveOf(data),
        now: Date.now(),
      })
    },
  })
  const missing = isApiError(transfer.error) && transfer.error.status === 404

  return (
    <div className="flex flex-col gap-4">
      <Link href="/ops/transfers" className={`self-start text-body-sm ${LINK}`}>
        All transfers
      </Link>
      {/* A load that failed with a transfer on screen keeps it */}
      {transfer.isError && transfer.data && (
        <Typography variant="body-sm" tone="muted">
          This transfer could not be loaded again. It is shown as it was when it
          last loaded.
        </Typography>
      )}
      <ContentState
        status={
          transfer.isPending
            ? 'loading'
            : showsLoadError(transfer)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the transfer"
        loading={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
        error={{
          title: missing
            ? 'There is no such transfer'
            : 'The transfer did not load',
          description: missing
            ? 'Check the link, or go back to the list.'
            : errorMessage(transfer.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void transfer.refetch(),
        }}
      >
        {transfer.data && <TransferView transfer={transfer.data} />}
      </ContentState>
    </div>
  )
}
