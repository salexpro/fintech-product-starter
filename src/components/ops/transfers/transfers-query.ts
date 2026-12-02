'use client'

import type { StatusPillStatus } from '@acme/ui'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'

export type OpsTransfer = components['schemas']['OpsTransfer']
export type OpsTransferSummary = components['schemas']['OpsTransferSummary']
export type OpsTransferState = components['schemas']['OpsTransferState']
export type TransferExit = components['schemas']['TransferExit']
export type TransferResolveNote = components['schemas']['TransferResolveNote']
export type TransferActionAnswer = components['schemas']['TransferActionAnswer']
export type LedgerPosting = components['schemas']['LedgerPosting']
export type AuditTrailEntry = components['schemas']['AuditTrailEntry']
export type TransferOutboxEvent = components['schemas']['TransferOutboxEvent']

/** The query of the list, as the API takes it. */
export type TransferListQuery = NonNullable<
  paths['/api/ops/v1/transfers']['get']['parameters']['query']
>

/** The query for one transfer, with its cache key. */
export const transferQueryOptions = (transferId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/transfers/{transferId}',
    { params: { path: { transferId } } },
    readPolicy('getOpsTransfer')
  )

/** One page of the list, with its cache key. */
export const transferListQueryOptions = (query: TransferListQuery) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/transfers',
    { params: { query } },
    readPolicy('listOpsTransfers')
  )

/** The start of every key of the lists, to refresh them all at once. */
export const transferListsKey = ['get', '/api/ops/v1/transfers'] as const

/** How each state the product keeps is shown to staff, with a pill of the kit. */
export const TRANSFER_STATE_PILLS = {
  created: { status: 'pending', label: 'Created' },
  held: { status: 'held', label: 'Held' },
  submitting: { status: 'processing', label: 'Submitting' },
  submitted: { status: 'processing', label: 'Submitted' },
  pending: { status: 'processing', label: 'Pending' },
  settled: { status: 'settled', label: 'Settled' },
  returned: { status: 'failed', label: 'Returned' },
  failed: { status: 'failed', label: 'Failed' },
  rejected: { status: 'failed', label: 'Rejected' },
  parked: { status: 'held', label: 'Parked' },
} as const satisfies Record<
  OpsTransferState,
  { status: StatusPillStatus; label: string }
>

export const KIND_LABELS = {
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
} as const

export const RAIL_LABELS = {
  bank: 'By bank',
  chain: 'On chain',
} as const

export const CUSTOMER_STATUS_LABELS = {
  active: 'Active',
  restricted: 'Restricted',
  closed: 'Closed',
} as const

/** A long id cut to its first characters, for a label. The whole id is in the link. */
export const shortId = (id: string) => id.slice(0, 8)
