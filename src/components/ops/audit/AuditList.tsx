'use client'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { useId } from 'react'
import { z } from 'zod'

import {
  Badge,
  DataTable,
  type DataTableColumn,
  type DataTableLinkProps,
} from '@acme/ui'
import {
  AUDIT_ACTIONS,
  AUDIT_ENTITY_TYPES,
  type AuditActorType,
  type AuditEntityType,
  type AuditSeverity,
} from '~domain/audit/types'
import { CursorPager } from '~components/data/CursorPager'
import { FilterBar } from '~components/data/FilterBar'
import { formatTime } from '~components/ops/holds/holds-query'
import { errorMessage } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'
import { defineUrlState, useUrlState } from '~lib/url-state'

import {
  actionWords,
  actorText,
  AUDIT_PERIODS,
  auditListQueryOptions,
  SEVERITY_BADGES,
  type AuditEntrySummary,
  type AuditListQuery,
  type AuditPeriod,
} from './audit-query'
import { IdFilterNotice } from './IdFilterNotice'
import { Code } from '~components/ops/Code'

const ANY = 'any'

const ACTOR_OPTIONS = [
  { value: ANY, label: 'Anyone' },
  { value: 'operator', label: 'Staff' },
  { value: 'user', label: 'Customers' },
  { value: 'system', label: 'The system' },
  { value: 'api_key', label: 'API keys' },
] as const satisfies readonly { value: AuditActorType | 'any'; label: string }[]

/** The kinds of record the log names, in words. */
export const TARGET_LABELS: Record<AuditEntityType, string> = {
  alert: 'Alert',
  api_key: 'API key',
  api_operation: 'API operation',
  approval_request: 'Approval request',
  conversion: 'Conversion',
  customer: 'Customer',
  kyb_application: 'Business review',
  kyc_application: 'Identity review',
  ledger_account: 'Ledger account',
  ledger_journal: 'Journal',
  order: 'Order',
  outbox_event: 'Outbox event',
  passkey: 'Passkey',
  recon_break: 'Reconciliation break',
  recon_source: 'Bank statements',
  screening_hold: 'Hold',
  step_up_grant: 'Step-up grant',
  system_switch: 'Switch',
  transfer: 'Transfer',
  user: 'User',
  webhook_delivery: 'Webhook delivery',
  webhook_endpoint: 'Webhook endpoint',
  withdrawal_destination: 'Withdrawal address',
}

const SEVERITY_OPTIONS = [
  { value: ANY, label: 'Any' },
  { value: 'low', label: 'Low and above' },
  { value: 'medium', label: 'Medium and above' },
  { value: 'high', label: 'High and above' },
  { value: 'critical', label: 'Critical only' },
] as const

type SeverityFilter = (typeof SEVERITY_OPTIONS)[number]['value']

const values = <T extends string>(options: readonly { value: T }[]) =>
  options.map((option) => option.value) as [T, ...T[]]

/**
 * The filters of the log, kept in the query string. The person who
 * acted has no field in the bar: the link on a row's page sets it.
 */
export const auditFilters = defineUrlState({
  actorType: z.enum(values(ACTOR_OPTIONS)).default(ANY),
  action: z.enum([ANY, ...AUDIT_ACTIONS]).default(ANY),
  targetType: z.enum([ANY, ...AUDIT_ENTITY_TYPES]).default(ANY),
  severity: z.enum(values<SeverityFilter>(SEVERITY_OPTIONS)).default(ANY),
  period: z
    .enum(Object.keys(AUDIT_PERIODS) as [AuditPeriod, ...AuditPeriod[]])
    .default('any'),
  targetId: z
    .string()
    .trim()
    .max(200)
    .regex(/^[A-Za-z0-9_.:-]*$/)
    .default(''),
  actor: z
    .string()
    .trim()
    .max(200)
    .regex(/^[A-Za-z0-9_.:-]*$/)
    .default(''),
})

function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

const targetText = (target: AuditEntrySummary['target']) =>
  TARGET_LABELS[target.type as AuditEntityType] ?? target.type

const columns: DataTableColumn<AuditEntrySummary>[] = [
  {
    id: 'action',
    header: 'What',
    cell: (entry) => actionWords(entry.action),
  },
  {
    id: 'who',
    header: 'Who',
    // A name stays whole
    nowrap: true,
    cell: (entry) => {
      const who = actorText(entry.actor)
      return who.charAt(0).toUpperCase() + who.slice(1)
    },
  },
  {
    id: 'record',
    header: 'Record',
    hideOnSmall: true,
    cell: (entry) => (
      // The word stays whole: only the id gives way in a narrow table
      <>
        {targetText(entry.target)} <Code>{entry.target.id}</Code>
      </>
    ),
  },
  {
    id: 'severity',
    header: 'Severity',
    cell: (entry) => {
      const badge = SEVERITY_BADGES[entry.severity as AuditSeverity]
      return <Badge tone={badge.tone}>{badge.label}</Badge>
    },
  },
  {
    id: 'at',
    header: 'When',
    numeric: true,
    cell: (entry) => formatTime(entry.at),
  },
]

/**
 * The audit log, newest first, a page at a time, with a filter for each
 * thing a row says: who acted, what they did, to which record, how
 * serious it was and when. The filters and the page are in the URL.
 */
export function AuditList() {
  const filters = useUrlState(auditFilters)
  const { actorType, action, targetType, severity, period, targetId, actor } =
    filters.values
  const tableId = useId()

  const query: Omit<AuditListQuery, 'from' | 'to'> = {
    ...(actorType !== ANY ? { actorType } : {}),
    ...(action !== ANY ? { action } : {}),
    ...(targetType !== ANY ? { targetType } : {}),
    ...(severity !== ANY ? { minSeverity: severity } : {}),
    ...(targetId !== '' ? { targetId } : {}),
    ...(actor !== '' ? { actorId: actor } : {}),
    ...(filters.cursor ? { cursor: filters.cursor } : {}),
  }
  // The page before stays on screen while the next one loads
  const entries = useQuery({
    ...auditListQueryOptions(query, period),
    placeholderData: keepPreviousData,
  })

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 px-4 pt-4 sm:px-6">
        <FilterBar
          state={filters}
          label="Filter the audit log"
          selects={[
            { key: 'actorType', label: 'Who', options: ACTOR_OPTIONS },
            {
              key: 'action',
              label: 'What',
              options: [
                { value: ANY, label: 'Any action' },
                ...AUDIT_ACTIONS.map((value) => ({
                  value,
                  label: actionWords(value),
                })),
              ],
            },
            {
              key: 'targetType',
              label: 'Record',
              options: [
                { value: ANY, label: 'Any record' },
                ...AUDIT_ENTITY_TYPES.map((value) => ({
                  value,
                  label: TARGET_LABELS[value],
                })),
              ],
            },
            { key: 'severity', label: 'Severity', options: SEVERITY_OPTIONS },
            {
              key: 'period',
              label: 'When',
              options: Object.entries(AUDIT_PERIODS).map(
                ([value, { label }]) => ({ value, label })
              ),
            },
          ]}
          search={{
            key: 'targetId',
            label: 'Record id',
            hint: 'The id of one record, in full.',
            invalidMessage: 'An id has letters, digits and dashes only.',
          }}
        />
        {actor !== '' && (
          <IdFilterNotice
            label="Only what this person did"
            value={actor}
            onClear={() => filters.set({ actor: '' })}
            clearLabel="Everyone"
          />
        )}
      </div>
      {entries.isError && entries.data && (
        <p className="px-4 text-body-sm text-fg-muted sm:px-6">
          The log could not be loaded again. These are the rows loaded before.
        </p>
      )}
      <DataTable
        id={tableId}
        columns={columns}
        rows={entries.data?.entries}
        rowKey={(entry) => entry.id}
        rowHref={(entry) => `/ops/audit/${entry.id}`}
        linkAs={RowLink}
        caption="Audit rows, newest first"
        loading={entries.isPending}
        error={
          showsLoadError(entries)
            ? {
                title: 'The audit log did not load',
                description: errorMessage(
                  entries.error,
                  'Try again in a moment.'
                ),
                onRetry: () => void entries.refetch(),
              }
            : null
        }
        empty={
          filters.filtered
            ? {
                title: 'No row matches these filters',
                description: 'Clear the filters to see the whole log.',
              }
            : { title: 'The log is empty' }
        }
      />
      <CursorPager
        state={filters}
        nextCursor={entries.data?.nextCursor}
        loading={entries.isPending || entries.isPlaceholderData}
        focusTarget={tableId}
        label="Pages of the audit log"
        className="px-4 pb-4 sm:px-6"
      />
    </div>
  )
}
