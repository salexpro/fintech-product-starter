'use client'

import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'

import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ContentState,
  DataTable,
  InfoList,
  InfoRow,
  Skeleton,
  Typography,
  type DataTableColumn,
} from '@acme/ui'
import type { AuditEntityType, AuditSeverity } from '~domain/audit/types'
import { formatTime } from '~components/ops/holds/holds-query'
import { errorMessage, isApiError } from '~lib/api/errors'
import { showsLoadError } from '~lib/api/polling'

import {
  actionWords,
  actorText,
  auditEntryQueryOptions,
  SEVERITY_BADGES,
  type AuditEntry,
} from './audit-query'
import { TARGET_LABELS } from './AuditList'

type Change = AuditEntry['changes'][number]

const LINK =
  'rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring'

const TRIGGER_LABELS = {
  api: 'A request to the API',
  manual: 'A person, by hand',
  webhook: 'A call from a provider',
  schedule: 'A scheduled job',
  system: 'Background work',
} as const

const ACTOR_TYPE_LABELS = {
  user: 'Customer',
  operator: 'Staff',
  api_key: 'API key',
  system: 'The system',
} as const

const changeColumns: DataTableColumn<Change>[] = [
  { id: 'field', header: 'Field', cell: (change) => change.label },
  {
    id: 'before',
    header: 'Before',
    cell: (change) => (
      <span className="[overflow-wrap:anywhere]">
        {change.before ?? 'None'}
      </span>
    ),
  },
  {
    id: 'after',
    header: 'After',
    cell: (change) => (
      <span className="[overflow-wrap:anywhere]">{change.after ?? 'None'}</span>
    ),
  },
]

function EntryView({ entry }: { entry: AuditEntry }) {
  const badge = SEVERITY_BADGES[entry.severity as AuditSeverity]
  const { target, actor } = entry
  const targetLabel =
    TARGET_LABELS[target.type as AuditEntityType] ?? target.type

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <Typography variant="h2" as="h1">
            {actionWords(entry.action)}
          </Typography>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
        <Typography tone="muted">
          By {actorText(actor)}, {formatTime(entry.at)}.
        </Typography>
      </div>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle as="h2">Who</CardTitle>
          </CardHeader>
          <CardContent>
            <InfoList>
              <InfoRow label="Kind" value={ACTOR_TYPE_LABELS[actor.type]} />
              {actor.name && <InfoRow label="Name" value={actor.name} />}
              {actor.id && (
                <InfoRow
                  label="User id"
                  value={<code className="break-all">{actor.id}</code>}
                />
              )}
              <InfoRow label="Through" value={TRIGGER_LABELS[entry.trigger]} />
              {entry.requestId && (
                <InfoRow
                  label="Request"
                  value={<code className="break-all">{entry.requestId}</code>}
                />
              )}
            </InfoList>
            {actor.id && actor.type !== 'system' && (
              <Link
                href={`/ops/audit?actor=${encodeURIComponent(actor.id)}`}
                className={`self-start text-body-sm ${LINK}`}
              >
                Everything {actor.name ?? 'this person'} did
              </Link>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle as="h2">The record</CardTitle>
          </CardHeader>
          <CardContent>
            <InfoList>
              <InfoRow label="Kind" value={targetLabel} />
              <InfoRow
                label="Id"
                value={
                  target.opsPath ? (
                    <Link href={target.opsPath} className={`break-all ${LINK}`}>
                      {target.id}
                    </Link>
                  ) : (
                    <code className="break-all">{target.id}</code>
                  )
                }
              />
              <InfoRow
                label="Action"
                value={<code className="break-all">{entry.action}</code>}
              />
            </InfoList>
            <Link
              href={`/ops/audit?targetType=${encodeURIComponent(target.type)}&targetId=${encodeURIComponent(target.id)}`}
              className={`self-start text-body-sm ${LINK}`}
            >
              Everything about this record
            </Link>
          </CardContent>
        </Card>
      </div>

      <Card padding="none" className="overflow-hidden">
        <DataTable
          columns={changeColumns}
          rows={entry.changes}
          rowKey={(change) => change.field}
          caption="What changed, in the fields that are safe to show"
          showCaption
          empty={{
            title: 'No field to show',
            description:
              'This row holds nothing on the list of plain fields. Provider answers, errors and nested values are never shown.',
          }}
        />
      </Card>
    </div>
  )
}

/**
 * One row of the audit log: who acted, through what, on which record,
 * and the plain fields that changed, through the same safe summary a
 * record's audit trail shows. It only reads.
 */
export function AuditEntryDetail({ auditId }: { auditId: string }) {
  const entry = useQuery(auditEntryQueryOptions(auditId))
  const missing = isApiError(entry.error) && entry.error.status === 404

  return (
    <div className="flex flex-col gap-4">
      <Link href="/ops/audit" className={`self-start text-body-sm ${LINK}`}>
        The audit log
      </Link>
      <ContentState
        status={
          entry.isPending
            ? 'loading'
            : showsLoadError(entry)
              ? 'error'
              : 'ready'
        }
        minHeight="16rem"
        loadingLabel="Loading the row"
        loading={
          <div className="flex flex-col gap-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-40 w-full" />
          </div>
        }
        error={{
          title: missing ? 'There is no such row' : 'The row did not load',
          description: missing
            ? 'Check the link, or go back to the log.'
            : errorMessage(entry.error, 'Try again in a moment.'),
          onRetry: missing ? undefined : () => void entry.refetch(),
        }}
      >
        {entry.data && <EntryView entry={entry.data} />}
      </ContentState>
    </div>
  )
}
