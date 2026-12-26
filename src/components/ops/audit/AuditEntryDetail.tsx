'use client'

import { useQuery } from '@tanstack/react-query'

import { Badge, DataTable, ShortId, type DataTableColumn } from '@acme/ui'
import { formatTime } from '~components/ops/format'
import {
  ChangeValue,
  namesOf,
  shownChanges,
} from '~components/ops/record/ChangeValue'
import {
  Fact,
  Facts,
  InWords,
  MoreLink,
  MUTED,
  Section,
} from '~components/ops/record/parts'
import {
  RecordHeader,
  RecordLayout,
  RecordPage,
} from '~components/ops/record/RecordPage'
import type { AuditEntityType, AuditSeverity } from '~domain/audit/types'

import {
  actionWords,
  actorText,
  auditEntryQueryOptions,
  SEVERITY_BADGES,
  type AuditEntry,
} from './audit-query'
import { TARGET_LABELS } from './AuditList'

type Change = AuditEntry['changes'][number]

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

/** The columns of what changed. A first value has nothing before it. */
function columnsOf(
  changes: readonly Change[],
  asset: Change | undefined,
  names: ReadonlyMap<string, string>
): DataTableColumn<Change>[] {
  const column = (
    at: 'before' | 'after',
    header: string
  ): DataTableColumn<Change> => ({
    id: at,
    header,
    nowrap: false,
    grow: at === 'after',
    cell: (change) => (
      <ChangeValue
        field={change.field}
        value={change[at]}
        asset={asset?.[at]}
        names={names}
      />
    ),
  })
  return [
    {
      id: 'field',
      header: 'Field',
      width: '10rem',
      cell: (change) => change.label,
    },
    ...(changes.some(({ before }) => before !== null)
      ? [column('before', 'Before'), column('after', 'After')]
      : [column('after', 'Value')]),
  ]
}

function EntryView({ entry }: { entry: AuditEntry }) {
  const badge = SEVERITY_BADGES[entry.severity as AuditSeverity]
  const { target, actor } = entry
  const { asset, changes } = shownChanges(entry.changes)
  const names = namesOf([actor, ...(entry.people ?? [])])
  const kind = TARGET_LABELS[target.type as AuditEntityType] ?? target.type

  return (
    <>
      <RecordHeader
        title={
          <InWords words={actionWords(entry.action)} code={entry.action} />
        }
        status={
          <Badge tone={badge.tone} size="sm">
            {badge.label}
          </Badge>
        }
      >
        By {actorText(actor)}, {formatTime(entry.at)}.
      </RecordHeader>
      <RecordLayout
        aside={
          <>
            <Section title="Record">
              <Facts>
                <Fact label="Kind">{kind}</Fact>
                <Fact label="Id">
                  <ShortId value={target.id} label="record id" />
                </Fact>
              </Facts>
              {target.opsPath && (
                <MoreLink href={target.opsPath}>Open the record</MoreLink>
              )}
              <MoreLink
                href={`/ops/audit?targetType=${encodeURIComponent(target.type)}&targetId=${encodeURIComponent(target.id)}`}
              >
                Everything about this record
              </MoreLink>
            </Section>
            <Section title="Who">
              <Facts>
                <Fact label="Kind">{ACTOR_TYPE_LABELS[actor.type]}</Fact>
                <Fact label="Name">{actor.name}</Fact>
                {actor.id && (
                  <Fact label="User id">
                    <ShortId value={actor.id} label="user id" />
                  </Fact>
                )}
                <Fact label="Through">{TRIGGER_LABELS[entry.trigger]}</Fact>
                {entry.requestId && (
                  <Fact label="Request id">
                    <ShortId value={entry.requestId} label="request id" />
                  </Fact>
                )}
              </Facts>
              {actor.id && actor.type !== 'system' && (
                <MoreLink
                  href={`/ops/audit?actor=${encodeURIComponent(actor.id)}`}
                >
                  Everything {actor.name ?? 'this person'} did
                </MoreLink>
              )}
            </Section>
          </>
        }
      >
        {changes.length > 0 ? (
          <Section title="What changed" flush>
            <DataTable
              columns={columnsOf(changes, asset, names)}
              rows={changes}
              rowKey={(change) => change.field}
              caption="What changed, in the fields that are safe to show"
              empty={{ title: 'No field to show' }}
              minHeight={0}
            />
          </Section>
        ) : (
          <Section title="What changed">
            <p className={MUTED}>
              This row holds nothing on the list of plain fields. Provider
              answers, errors and nested values are never shown.
            </p>
          </Section>
        )}
      </RecordLayout>
    </>
  )
}

/**
 * One row of the audit log: who acted, through what, on which record,
 * and the plain fields that changed, through the same safe summary a
 * record's audit trail shows. It only reads.
 */
export function AuditEntryDetail({ auditId }: { auditId: string }) {
  const entry = useQuery(auditEntryQueryOptions(auditId))
  return (
    <RecordPage
      back={{ href: '/ops/audit', label: 'The audit log' }}
      noun="row"
      query={entry}
    >
      {(data) => <EntryView entry={data} />}
    </RecordPage>
  )
}
