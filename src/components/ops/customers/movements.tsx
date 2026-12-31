'use client'

import type { ReactNode } from 'react'

import {
  AmountDisplay,
  DataTable,
  StatusPill,
  type DataTableColumn,
  type StatusPillProps,
} from '@acme/ui'
import { sidesOf } from '~components/ops/conversions/ConversionDetail'
import {
  CONVERSION_STATE_LABELS,
  CONVERSION_STATE_PILLS,
  customerConversionsHref,
  type OpsConversionSummary,
} from '~components/ops/conversions/conversions-query'
import { amountDisplayOf, formatListTime } from '~components/ops/format'
import { RowLink } from '~components/ops/list-parts'
import { orderTitle } from '~components/ops/orders/OrdersList'
import {
  customerOrdersHref,
  ORDER_STATE_LABELS,
  ORDER_STATE_PILLS,
  type OpsOrderSummary,
} from '~components/ops/orders/orders-query'
import { MoreLink, MUTED, Section } from '~components/ops/record/parts'
import {
  customerTransfersHref,
  KIND_LABELS,
  TRANSFER_STATE_PILLS,
  type OpsTransferSummary,
} from '~components/ops/transfers/transfers-query'

import type { OpsCustomer } from './customers-query'

/**
 * The transfers, orders and conversions of a customer in one list, the
 * newest first: a person looks for what happened, not for which table of
 * ours has it. Each leads to its own page.
 */
interface Movement {
  id: string
  href: string
  /** "Withdrawal of $150.00", "Buy 4 NOVA". */
  what: ReactNode
  pill: Pick<StatusPillProps, 'status' | 'label'>
  at: string
}

const ofTransfer = (transfer: OpsTransferSummary): Movement => ({
  id: transfer.id,
  href: `/ops/transfers/${transfer.id}`,
  what: (
    <>
      {KIND_LABELS[transfer.kind]} of{' '}
      <AmountDisplay
        value={transfer.amount}
        {...amountDisplayOf(transfer.asset)}
      />
    </>
  ),
  pill: TRANSFER_STATE_PILLS[transfer.state],
  at: transfer.createdAt,
})

const ofOrder = (order: OpsOrderSummary): Movement => ({
  id: order.id,
  href: `/ops/orders/${order.id}`,
  what: orderTitle(order),
  pill: {
    status: ORDER_STATE_PILLS[order.state],
    label: ORDER_STATE_LABELS[order.state],
  },
  at: order.createdAt,
})

function ofConversion(conversion: OpsConversionSummary): Movement {
  const { from, into } = sidesOf(conversion)
  return {
    id: conversion.id,
    href: `/ops/conversions/${conversion.id}`,
    what: (
      <>
        Conversion of {from} to {into}
      </>
    ),
    pill: {
      status: CONVERSION_STATE_PILLS[conversion.state],
      label: CONVERSION_STATE_LABELS[conversion.state],
    },
    at: conversion.createdAt,
  }
}

const newestFirst = (a: Movement, b: Movement) => b.at.localeCompare(a.at)

const STATE: DataTableColumn<Movement> = {
  id: 'state',
  header: 'State',
  onSmall: 'aside',
  cell: ({ pill }) => <StatusPill quiet {...pill} />,
}

const PAST_COLUMNS: DataTableColumn<Movement>[] = [
  { id: 'what', header: 'What', width: '15rem', cell: ({ what }) => what },
  STATE,
  {
    id: 'at',
    header: 'Started',
    numeric: true,
    width: '9rem',
    onSmall: 'line',
    cell: ({ at }) => formatListTime(at),
  },
]

type Freeze = NonNullable<
  OpsCustomer['underWay']['transfers']
>[number]['freeze']

/**
 * What the customer asked for that has not ended, each with what a freeze
 * does to it. Once the account is frozen, with what it did.
 */
export function UnderWay({ customer }: { customer: OpsCustomer }) {
  const { underWay, status } = customer
  const rows = [
    ...(underWay.transfers ?? []).map(({ transfer, freeze }) => ({
      ...ofTransfer(transfer),
      freeze,
    })),
    ...(underWay.orders ?? []).map(({ order, freeze }) => ({
      ...ofOrder(order),
      freeze,
    })),
    ...(underWay.conversions ?? []).map(({ conversion, freeze }) => ({
      ...ofConversion(conversion),
      freeze,
    })),
  ].sort(newestFirst)
  const unread = (['transfers', 'orders', 'conversions'] as const).filter(
    (name) => underWay[name] === null
  )

  const columns: DataTableColumn<Movement & { freeze: Freeze }>[] = [
    {
      id: 'what',
      header: 'What',
      width: '14rem',
      // The sentence beside it takes two lines, so there is room for when
      cell: ({ what, at }) => (
        <>
          {what}
          <span className="block font-normal text-fg-muted">
            {formatListTime(at)}
          </span>
        </>
      ),
    },
    STATE,
    {
      id: 'freeze',
      header:
        status === 'restricted' ? 'What the freeze did' : 'What a freeze does',
      grow: true,
      nowrap: false,
      cell: ({ freeze }) => freeze.note,
    },
  ]

  return (
    <Section title="Under way" flush>
      {rows.length > 0 ? (
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={({ id }) => id}
          rowHref={({ href }) => href}
          linkAs={RowLink}
          caption="What has not ended yet, the newest first"
          empty={{ title: 'Nothing is under way' }}
          // Loaded with the customer, so there is no load to keep room for
          minHeight={0}
        />
      ) : (
        unread.length === 0 && (
          <p className={`p-4 ${MUTED}`}>Nothing is under way.</p>
        )
      )}
      {/* Said, so that what a role is not shown never looks like nothing */}
      {unread.map((name) => (
        <p key={name} className={`px-4 py-3 ${MUTED}`}>
          Your role does not read {name}.
        </p>
      ))}
    </Section>
  )
}

/** How many of what has ended are shown. The lists have the rest. */
const SHOWN = 10

/**
 * What has ended, however it ended, with the way to all of each kind. Not
 * there while nothing has.
 */
export function PastActivity({ customer }: { customer: OpsCustomer }) {
  const { id, latest } = customer
  const rows = [
    ...(latest.transfers ?? []).map(ofTransfer),
    ...(latest.orders ?? []).map(ofOrder),
    ...(latest.conversions ?? []).map(ofConversion),
  ]
    .sort(newestFirst)
    .slice(0, SHOWN)
  if (rows.length === 0) return null

  const lists = [
    { of: latest.transfers, name: 'transfers', href: customerTransfersHref },
    { of: latest.orders, name: 'orders', href: customerOrdersHref },
    {
      of: latest.conversions,
      name: 'conversions',
      href: customerConversionsHref,
    },
  ].filter((list) => list.of && list.of.length > 0)

  return (
    <Section title="Past activity" flush>
      <DataTable
        columns={PAST_COLUMNS}
        rows={rows}
        rowKey={(row) => row.id}
        rowHref={(row) => row.href}
        linkAs={RowLink}
        caption="What has ended, the newest first"
        empty={{ title: 'Nothing has ended yet' }}
        minHeight={0}
      />
      <div className="flex flex-wrap gap-x-6 gap-y-2 border-t border-border px-4 py-3">
        {lists.map(({ name, href }) => (
          <MoreLink key={name} href={href(id)}>{`All their ${name}`}</MoreLink>
        ))}
      </div>
    </Section>
  )
}
