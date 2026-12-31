'use client'

import { useQuery } from '@tanstack/react-query'
import { useId, useState, type ReactNode } from 'react'

import { AmountDisplay, Button, ShortId, StatusPill, Timeline } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { When } from '~components/app/When'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { amountDisplayOf } from '~components/ops/format'
import {
  CustomerCard,
  customerTitle,
} from '~components/ops/record/CustomerCard'
import { Events } from '~components/ops/record/Events'
import {
  Fact,
  Facts,
  InWords,
  MoreLink,
  Section,
  Since,
  times,
} from '~components/ops/record/parts'
import { Postings } from '~components/ops/record/Postings'
import { reasonInWords } from '~components/ops/record/reason-words'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { pollInterval, stopOnClientError } from '~lib/api/polling'

import { TransferActions } from './TransferActions'
import {
  customerTransfersHref,
  KIND_LABELS,
  lastMoveOf,
  movesByItself,
  RAIL_LABELS,
  TRANSFER_STATE_PILLS,
  transferQueryOptions,
  type OpsTransfer,
} from './transfers-query'

const HOLD_STATE_LABELS = {
  open: 'Open',
  released: 'Released',
  rejected: 'Rejected',
} as const

/** Where it stands and why, in a sentence or two. */
function standingOf(transfer: OpsTransfer): ReactNode {
  const { park, hold } = transfer
  if (park) return `${park.label}. ${park.meaning}`
  if (transfer.state === 'held') {
    return hold
      ? `${hold.reasonLabel}. It waits until somebody decides on its hold.`
      : 'It waits until somebody decides on its hold.'
  }
  if (transfer.waitsUntil && transfer.state === 'submitting') {
    return (
      <>
        It goes out after <When at={transfer.waitsUntil} withTime />. The
        customer got back into their account a short while ago, and nothing
        leaves it until then.
      </>
    )
  }
  if (transfer.state === 'exchanging') {
    return 'It goes out once its Travel Rule record is settled.'
  }
  if (transfer.state === 'settled' && transfer.nextAttemptAt) {
    // It has ended and is still asked about: say why
    return 'The bank can still send it back, so it is asked until the return window closes.'
  }
  if (movesByItself(transfer)) {
    return 'It is on its way. Background work asks the provider about it.'
  }
  return transfer.reason ? (
    <InWords
      words={`${transfer.reasonLabel ?? reasonInWords(transfer.reason)}.`}
      code={transfer.reason}
    />
  ) : null
}

/** Why and since when it is parked, with the facts the park recorded. */
function Park({ park }: { park: NonNullable<OpsTransfer['park']> }) {
  return (
    <Section
      title="Why it was parked"
      aside={
        park.at && (
          <>
            <Since at={park.at} /> ago
          </>
        )
      }
    >
      <Facts>
        <Fact label="Reason">
          <InWords words={park.label} code={park.reason} />
        </Fact>
        <Fact label="It was">{TRANSFER_STATE_PILLS[park.from].label}</Fact>
        <Fact label="Parked" at={park.at} />
        {park.attempts !== null && (
          <Fact label="Tries to hand it over">{String(park.attempts)}</Fact>
        )}
        {park.checks !== null && (
          <Fact label="Status checks">{String(park.checks)}</Fact>
        )}
        {park.returnReason && (
          <Fact label="The bank said">
            <InWords
              words={reasonInWords(park.returnReason)}
              code={park.returnReason}
            />
          </Fact>
        )}
        <Fact label="The payout check said">{park.because}</Fact>
        {park.providerMayHave !== null && (
          <Fact label="With the provider">
            {park.providerMayHave
              ? 'It may have taken it already'
              : 'It never had it'}
          </Fact>
        )}
      </Facts>
    </Section>
  )
}

/** To the page where somebody decides: a button while it waits for that. */
function WayOn({
  href,
  waits,
  children,
}: {
  href: string
  waits: boolean
  children: string
}) {
  return waits ? (
    <Button asChild size="sm" className="self-start">
      <Link href={href}>{children}</Link>
    </Button>
  ) : (
    <MoreLink href={href}>{children}</MoreLink>
  )
}

/** The check that stopped it, and the way to the decision. */
function Hold({ transfer }: { transfer: OpsTransfer }) {
  const { hold } = transfer
  return (
    <Section title="Screening hold">
      <Facts>
        <Fact label="State">
          {hold ? HOLD_STATE_LABELS[hold.state] : 'It could not be read here'}
        </Fact>
        {hold && (
          <>
            <Fact label="Reason">
              <InWords words={hold.reasonLabel} code={hold.reason} />
            </Fact>
            <Fact label="Held since" at={hold.openedAt} />
          </>
        )}
        {!hold && transfer.holdId && (
          <Fact label="Hold id">
            <ShortId value={transfer.holdId} label="hold id" />
          </Fact>
        )}
      </Facts>
      {hold && (
        <WayOn href={`/ops/holds/${hold.id}`} waits={hold.state === 'open'}>
          Open the hold
        </WayOn>
      )}
    </Section>
  )
}

function TravelRule({ transfer }: { transfer: OpsTransfer }) {
  return (
    <Section title="Travel Rule">
      <Facts>
        <Fact label="Record">{transfer.travelRule?.stateLabel}</Fact>
      </Facts>
      <WayOn
        href={`/ops/travel-rule/${transfer.id}`}
        waits={transfer.travelRule?.state === 'in_review'}
      >
        Open the Travel Rule record
      </WayOn>
    </Section>
  )
}

/** What to look up about the transfer itself. */
function Details({ transfer }: { transfer: OpsTransfer }) {
  const { counterparty } = transfer
  return (
    <Section title="Transfer">
      <Facts>
        {counterparty && (
          <Fact label={transfer.kind === 'deposit' ? 'From' : 'To'}>
            {counterparty.label}
            <span className="block text-fg-muted">
              {counterparty.reference}
            </span>
          </Fact>
        )}
        <Fact label="How">{RAIL_LABELS[transfer.rail]}</Fact>
        <Fact label="Created" at={transfer.createdAt} />
        <Fact label="Settled" at={transfer.settledAt} />
        {/* A settled one ends when it settles */}
        {transfer.completedAt !== transfer.settledAt && (
          <Fact label="Ended" at={transfer.completedAt} />
        )}
        <Fact label="Transfer id">
          <ShortId value={transfer.id} label="transfer id" />
        </Fact>
      </Facts>
    </Section>
  )
}

/** The states in which the provider has not been told of it. */
const BEFORE_HAND_OVER: ReadonlySet<OpsTransfer['state']> = new Set([
  'created',
  'held',
  'exchanging',
])

/** What the provider knows it by, and how it is asked about. */
function Provider({ transfer }: { transfer: OpsTransfer }) {
  return (
    <Section title="Provider">
      <Facts>
        <Fact label="Reference">
          {transfer.providerReference ? (
            <ShortId
              value={transfer.providerReference}
              label="provider's reference"
            />
          ) : BEFORE_HAND_OVER.has(transfer.park?.from ?? transfer.state) ? (
            'Not handed over yet'
          ) : (
            'It gave none'
          )}
        </Fact>
        <Fact label="Asked under">
          <ShortId
            value={transfer.providerKey}
            label="key it was asked under"
          />
        </Fact>
        {transfer.attempt > 0 && (
          <Fact label="Status checks">{String(transfer.attempt)}</Fact>
        )}
        <Fact label="Next check" at={transfer.nextAttemptAt} />
        {transfer.resumes > 0 && (
          <Fact label="Sent back by staff">{times(transfer.resumes)}</Fact>
        )}
      </Facts>
    </Section>
  )
}

function TransferView({ transfer }: { transfer: OpsTransfer }) {
  const headingId = useId()
  const { park, customer } = transfer
  // Its ways out stay on the page after one was taken, with the answer
  const [wasParked, setWasParked] = useState(park !== null)
  if (park !== null && !wasParked) setWasParked(true)

  return (
    <>
      <RecordHeader
        title={
          <>
            {KIND_LABELS[transfer.kind]} of{' '}
            <AmountDisplay
              value={transfer.amount}
              {...amountDisplayOf(transfer.asset)}
            />
          </>
        }
        owner={{ id: customer.id, name: customerTitle(customer) }}
        status={<StatusPill {...TRANSFER_STATE_PILLS[transfer.state]} />}
      >
        {standingOf(transfer)}
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <CustomerCard
              customer={customer}
              more={{
                href: customerTransfersHref(customer.id),
                label: 'All their transfers',
              }}
            />
            <Details transfer={transfer} />
            <Provider transfer={transfer} />
          </>
        }
        past={
          <>
            <Section title="Timeline">
              <Timeline steps={transfer.timeline} />
            </Section>
            <Postings postings={transfer.postings} />
            <Events events={transfer.events} />
            <AuditTrail trail={transfer.auditTrail} />
          </>
        }
      >
        {wasParked && (
          <ActionsSection title="What to do" headingId={headingId}>
            <TransferActions transfer={transfer} headingId={headingId} />
          </ActionsSection>
        )}
        {park && <Park park={park} />}
        {transfer.holdId && <Hold transfer={transfer} />}
        {transfer.travelRule && <TravelRule transfer={transfer} />}
      </RecordLayout>
    </>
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
  return (
    <RecordPage
      back={{ href: '/ops/transfers', label: 'All transfers' }}
      noun="transfer"
      query={transfer}
    >
      {(data) => <TransferView transfer={data} />}
    </RecordPage>
  )
}
