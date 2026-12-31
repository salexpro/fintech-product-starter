'use client'

import { useQuery } from '@tanstack/react-query'
import { useId, useState } from 'react'

import { AmountDisplay, ShortId, StatusPill, Timeline } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { amountDisplayOf } from '~components/ops/format'
import { customerHref } from '~components/ops/list-parts'
import {
  CustomerCard,
  customerTitle,
} from '~components/ops/record/CustomerCard'
import { Decided } from '~components/ops/record/Decided'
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
import { TEXT_LINK } from '~components/ops/text-link'
import { customerTransfersHref } from '~components/ops/transfers/transfers-query'

import { CheckFound } from './CheckFound'
import { declaredWords } from './hold-words'
import { HoldActions } from './HoldActions'
import {
  COUNTERPARTY_KIND_LABELS,
  HOLD_STATE_PILLS,
  holdQueryOptions,
  type Hold,
} from './holds-query'

/** Only transfers are held today (HoldSubjectType). */
const MOVEMENT_TITLES = { out: 'Withdrawal of', in: 'Deposit of' } as const

/** What was screened: where the money goes or comes from, and since when. */
function Movement({ hold }: { hold: Hold }) {
  const { counterparty, subject } = hold
  return (
    <Section title="Transfer">
      <Facts>
        <Fact label={hold.direction === 'out' ? 'To' : 'From'}>
          {counterparty ? (
            <>
              {COUNTERPARTY_KIND_LABELS[counterparty.kind]}
              <span className="block text-fg-muted">
                {counterparty.reference}
              </span>
            </>
          ) : (
            'Not named'
          )}
        </Fact>
        <Fact label="Declared as">
          {hold.declared &&
            declaredWords(hold.declared, customerTitle(hold.customer))}
        </Fact>
        <Fact label="Held since" at={hold.openedAt} />
        <Fact label="Transfer id">
          <ShortId value={subject.id} label="transfer id" />
        </Fact>
      </Facts>
      <MoreLink href={`/ops/transfers/${subject.id}`}>
        Open the transfer
      </MoreLink>
    </Section>
  )
}

/** What to do with a true match, which neither button is for. */
function TrueMatch({ hold }: { hold: Hold }) {
  return (
    <Notice tone="warning">
      If the match is true, do not reject this hold: a rejection gives the money
      back to the customer. Leave it open, so the money stays locked. Then
      freeze{' '}
      <Link href={customerHref(hold.customer.id)} className={TEXT_LINK}>
        the customer&apos;s account
      </Link>{' '}
      and report the match.
    </Notice>
  )
}

function HoldView({ hold }: { hold: Hold }) {
  const headingId = useId()
  const { customer, decision } = hold
  // The buttons stay on the page after one was pressed, with the answer
  const [wasOpen] = useState(hold.state === 'open')

  return (
    <>
      <RecordHeader
        title={
          <>
            {MOVEMENT_TITLES[hold.direction]}{' '}
            <AmountDisplay
              value={hold.amount}
              {...amountDisplayOf(hold.asset)}
            />
          </>
        }
        owner={{ id: customer.id, name: customerTitle(customer) }}
        status={<StatusPill {...HOLD_STATE_PILLS[hold.state]} />}
      >
        {hold.reasonLabel}. {hold.reasonMeaning}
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
            <Movement hold={hold} />
          </>
        }
        past={
          <>
            <Section title="Timeline">
              <Timeline steps={hold.timeline} />
            </Section>
            <AuditTrail trail={hold.auditTrail} />
          </>
        }
      >
        <ActionsSection title="Decision" headingId={headingId}>
          {decision && (
            <Decided
              by={decision.by.name ?? decision.by.id}
              at={decision.at}
              why={decision.noteLabel}
            />
          )}
          {hold.state === 'open' &&
            hold.reason === 'SCREENING_COUNTERPARTY_WATCHED' && (
              <TrueMatch hold={hold} />
            )}
          {wasOpen && <HoldActions hold={hold} headingId={headingId} />}
        </ActionsSection>
        <CheckFound finding={hold} customerName={customerTitle(customer)}>
          <Fact label="Reference">
            {hold.providerReference ? (
              <ShortId
                value={hold.providerReference}
                label="provider's reference"
              />
            ) : (
              'The provider could not check it'
            )}
          </Fact>
        </CheckFound>
      </RecordLayout>
    </>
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
  return (
    <RecordPage
      back={{ href: '/ops/holds', label: 'All holds' }}
      noun="hold"
      query={hold}
    >
      {(data) => <HoldView hold={data} />}
    </RecordPage>
  )
}
