'use client'

import type { StatusPillStatus } from '@acme/ui'
import { $api } from '~lib/api/client'
import { readPolicy } from '~lib/api/query-policy'
import type { components, paths } from '~lib/api/schema.gen'

type Schemas = components['schemas']
export type ReconBreak = Schemas['ReconBreak']
export type ReconBreakSummary = Schemas['ReconBreakSummary']
export type ReconStatement = Schemas['ReconStatement']
export type ReconStatementSummary = Schemas['ReconStatementSummary']
export type ReconImport = Schemas['ReconImport']
export type ReconProof = Schemas['ReconProof']
export type BankLine = Schemas['BankLine']

export type BreakListQuery = NonNullable<
  paths['/api/ops/v1/reconciliation/breaks']['get']['parameters']['query']
>

export const statementsQueryOptions = (cursor: string | null) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/reconciliation/statements',
    { params: { query: cursor ? { cursor } : {} } },
    readPolicy('listReconStatements')
  )

export const statementQueryOptions = (statementId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/reconciliation/statements/{statementId}',
    { params: { path: { statementId } } },
    readPolicy('getReconStatement')
  )

export const breaksQueryOptions = (query: BreakListQuery) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/reconciliation/breaks',
    { params: { query } },
    readPolicy('listReconBreaks')
  )

export const breakQueryOptions = (breakId: string) =>
  $api.queryOptions(
    'get',
    '/api/ops/v1/reconciliation/breaks/{breakId}',
    { params: { path: { breakId } } },
    readPolicy('getReconBreak')
  )

/** The start of every key a resolved break changes. */
export const reconListKeys = [
  ['get', '/api/ops/v1/reconciliation/statements'],
  ['get', '/api/ops/v1/reconciliation/statements/{statementId}'],
  ['get', '/api/ops/v1/reconciliation/breaks'],
] as const

// The bank's days are days in UTC. Times are shown in UTC here, so a
// line never seems to be on another day than its statement.
const day = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeZone: 'UTC',
})
const moment = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
})

export const formatDay = (iso: string) => day.format(new Date(iso))
export const formatUtc = (iso: string) => `${moment.format(new Date(iso))} UTC`

const time = new Intl.DateTimeFormat('en-US', {
  timeStyle: 'short',
  timeZone: 'UTC',
})

/** The time of day alone, for a table that is all one day of the bank. */
export const formatUtcTime = (iso: string) => time.format(new Date(iso))

export const isZero = (amount: string) => /^-?0(\.0+)?$/.test(amount)

const DAY_PILLS = {
  clean: { status: 'settled', label: 'Agrees' },
  open: { status: 'held', label: 'Open break' },
  // Only a day with nothing left to match is green
  waiting: { status: 'processing', label: 'Waiting' },
  carried: { status: 'pending', label: 'Carried over' },
  accepted: { status: 'pending', label: 'Accepted' },
  unexplained: { status: 'failed', label: 'Not explained' },
} as const satisfies Record<
  ReconStatementSummary['status'],
  { status: StatusPillStatus; label: string }
>

/** The outcome of a day in a word or two. */
export function dayPill(
  day: Pick<ReconStatementSummary, 'status' | 'openBreaks' | 'proof'>
): { status: StatusPillStatus; label: string } {
  const pill = DAY_PILLS[day.status]
  // Every movement has its match, and one crossed the end of the day
  if (day.status === 'clean' && !isZero(day.proof.difference)) {
    return { ...pill, label: 'All matched' }
  }
  return day.status === 'open' && day.openBreaks > 1
    ? { ...pill, label: `${day.openBreaks} open breaks` }
    : pill
}

/** The outcome of a day in a sentence. */
export function dayLine({
  status,
  openBreaks,
  proof,
}: Pick<ReconStatementSummary, 'status' | 'openBreaks' | 'proof'>): string {
  switch (status) {
    case 'unexplained':
      if (!isZero(proof.atOpening) && proof.atOpening === proof.unexplained) {
        return 'The bank and the ledger differed already when the first statement began, by the amount that is not explained. It stays on every day. Ask an engineer to look at it.'
      }
      return 'Part of the difference is not explained by anything here. Ask an engineer to look at it.'
    case 'open':
      return openBreaks === 0
        ? 'Something booked this day does not agree and is not dealt with yet. It is for someone else in ops: your lists leave it out.'
        : 'Something booked this day does not agree and is not dealt with yet. Open the breaks below to see what to do.'
    case 'waiting':
      return 'Something booked this day has no other side yet, and it may still come. There is nothing to do about it for now.'
    case 'carried':
      return 'Nothing booked this day is open or waiting. Something of a day before still is, and it stays in the sums until it ends.'
    case 'accepted':
      return 'Everything has its match but what a person accepted, on this day or before. No break is open, and the accepted amounts stay in the difference.'
    case 'clean':
      return isZero(proof.difference)
        ? 'The bank and the ledger agree, to the cent.'
        : 'Every movement has its match. The difference is movements that one side booked before the end of the day and the other after it.'
  }
}

export const BREAK_PILLS = {
  open: { status: 'held', label: 'Open' },
  cleared: { status: 'settled', label: 'Cleared' },
  resolved: { status: 'settled', label: 'Resolved' },
} as const satisfies Record<
  ReconBreak['state'],
  { status: StatusPillStatus; label: string }
>

export const LINE_KIND_LABELS: Record<BankLine['kind'], string> = {
  deposit: 'Deposit',
  payout: 'Withdrawal',
  return: 'Return',
  broker_settlement: 'Share order',
  other: 'Other',
}

const JOURNAL_KIND_LABELS: Record<string, string> = {
  'deposit.settled': 'Deposit',
  'deposit.settled.reverted': 'Returned deposit',
  'withdrawal.settled': 'Withdrawal',
  'withdrawal.settled.reverted': 'Returned withdrawal',
  'trade.settled': 'Share order',
}

/** What moved, by the kind of a bank line or of a journal. */
export const movementLabel = (kind: string): string =>
  Object.hasOwn(LINE_KIND_LABELS, kind)
    ? LINE_KIND_LABELS[kind as BankLine['kind']]
    : (JOURNAL_KIND_LABELS[kind] ?? kind)
