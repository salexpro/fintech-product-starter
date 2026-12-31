'use client'

import { useQuery } from '@tanstack/react-query'
import { useId } from 'react'

import { Badge, ShortId, StatusPill, Timeline } from '@acme/ui'
import { ActionsSection } from '~components/ops/ActionsSection'
import { AuditTrail } from '~components/ops/AuditTrail'
import { breakable } from '~components/ops/Code'
import { formatListTime } from '~components/ops/format'
import { Fact, Facts, MoreLink, Section } from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import { pollInterval, stopOnClientError } from '~lib/api/polling'

import { customerLabel, standingOf } from './customer-words'
import { CustomerActions } from './CustomerActions'
import { CustomerMoney } from './CustomerMoney'
import {
  CUSTOMER_KIND_LABELS,
  CUSTOMER_STATUS_PILLS,
  customerQueryOptions,
  lastMoveOf,
  type OpsCustomer,
} from './customers-query'
import { LevelCard } from './LevelCard'
import { PastActivity, UnderWay } from './movements'
import { SecondFactorAction } from './SecondFactorAction'

/** Who they are, and how they sign in. */
function Who({ customer }: { customer: OpsCustomer }) {
  const headingId = useId()
  const { user, application } = customer
  return (
    <Section title="Customer" headingId={headingId}>
      <Facts>
        <Fact label="Email">{customer.email && breakable(customer.email)}</Fact>
        <Fact label="Kind">{CUSTOMER_KIND_LABELS[customer.kind]}</Fact>
        {customer.kind === 'business' && (
          <Fact label="Applicant">{user.name}</Fact>
        )}
        <Fact label="Identity">
          {customer.verifiedAt ? (
            'Verified'
          ) : (
            <Badge tone="warning" size="sm">
              Not verified
            </Badge>
          )}
        </Fact>
        {application?.politicallyExposed && (
          <Fact label="Politically exposed">
            <Badge tone="warning" size="sm">
              Yes
            </Badge>
          </Fact>
        )}
        <Fact label="Second factor">{user.secondFactor ? 'On' : 'Off'}</Fact>
        <Fact label="Since" at={customer.createdAt} />
        <Fact label="Customer id">
          <ShortId value={customer.id} label="customer id" />
        </Fact>
      </Facts>
      <SecondFactorAction customer={customer} headingId={headingId} />
      {application && (
        <MoreLink href={`/ops/${application.type}/${application.id}`}>
          {application.type === 'kyc'
            ? 'Open the identity review'
            : 'Open the business review'}
        </MoreLink>
      )}
    </Section>
  )
}

/**
 * Where they can send to, the newest first. One that was added last night is
 * what a stranger in the account leaves behind.
 */
function Addresses({
  addresses,
}: {
  addresses: NonNullable<OpsCustomer['addresses']>
}) {
  return (
    <Section title="Saved addresses">
      <Facts>
        {addresses.map(
          ({ id, label, address, addedAt, usable, usableAfter }) => (
            <Fact key={id} label={label}>
              {address}
              <span className="block text-fg-muted">
                Added {formatListTime(addedAt)}
                {!usable && `, usable from ${formatListTime(usableAfter)}`}
              </span>
            </Fact>
          )
        )}
      </Facts>
    </Section>
  )
}

function CustomerView({ customer }: { customer: OpsCustomer }) {
  const headingId = useId()
  const { status, addresses, timeline } = customer
  const name = customerLabel(customer)

  return (
    <>
      <RecordHeader
        title={name}
        status={<StatusPill {...CUSTOMER_STATUS_PILLS[status]} />}
      >
        {standingOf(customer)}
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <Who customer={customer} />
            {addresses && addresses.length > 0 && (
              <Addresses addresses={addresses} />
            )}
          </>
        }
        past={
          <>
            <PastActivity customer={customer} />
            {/* That they opened an account is among the facts */}
            {timeline.length > 1 && (
              <Section title="Timeline">
                <Timeline steps={timeline} />
              </Section>
            )}
            <AuditTrail trail={customer.auditTrail} />
          </>
        }
      >
        {status !== 'closed' && (
          <ActionsSection title="Account" headingId={headingId}>
            <CustomerActions customer={customer} headingId={headingId} />
          </ActionsSection>
        )}
        <CustomerMoney money={customer.money} />
        <UnderWay customer={customer} />
        <LevelCard customerId={customer.id} customerName={name} />
      </RecordLayout>
    </>
  )
}

/**
 * One customer as a whole, the page somebody on staff has open while the
 * customer is on the phone: who they are and whether the account is frozen,
 * the one button that matters, the money, what is under way and what a freeze
 * does to it, how much they may move, and then the past.
 */
export function CustomerDetail({ customerId }: { customerId: string }) {
  const customer = useQuery({
    ...customerQueryOptions(customerId),
    refetchInterval: (query) => {
      const data = query.state.data
      if (!data || stopOnClientError(query.state.error)) return false
      const lastChangedAt = lastMoveOf(data)
      return pollInterval({
        isFinal: lastChangedAt === null,
        lastChangedAt,
        now: Date.now(),
      })
    },
  })
  return (
    <RecordPage
      back={{ href: '/ops/customers', label: 'All customers' }}
      noun="customer"
      query={customer}
    >
      {(data) => <CustomerView customer={data} />}
    </RecordPage>
  )
}
