import { useId } from 'react'

import { Card, CardContent, CardHeader, CardTitle } from '@acme/ui'
import type { components } from '~lib/api/schema.gen'

import { formatTime } from './holds-query'

export type AuditTrailData = components['schemas']['AuditTrail']
type Entry = AuditTrailData['entries'][number]

const ACTOR_TYPES: Record<Entry['actor']['type'], string> = {
  user: 'The customer',
  operator: 'A member of staff',
  api_key: 'An API key',
  system: 'The system',
}

const SEVERITIES: Record<Entry['severity'], string> = {
  info: 'Information',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
}

/** Who acted, by name when it is known. */
function actorOf({ actor }: Entry): string {
  return actor.name ?? ACTOR_TYPES[actor.type] ?? actor.type
}

/** One field before and after, in words. */
function changeOf(change: Entry['changes'][number]): string {
  if (change.before === null) return change.after ?? 'None'
  return `${change.before} to ${change.after ?? 'None'}`
}

/**
 * A record's audit trail: who did what, when, how serious it was, and
 * the few plain fields that changed. The API sends it only to roles
 * that read the audit log, and the screen leaves the section out when
 * it is null.
 */
export function AuditTrail({
  trail,
  headingLevel = 'h2',
}: {
  trail: AuditTrailData
  headingLevel?: 'h2' | 'h3'
}) {
  const headingId = useId()
  return (
    <Card role="region" aria-labelledby={headingId}>
      <CardHeader>
        <CardTitle as={headingLevel} id={headingId}>
          Audit trail
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {trail.truncated && (
          <p className="text-body-sm text-fg-muted">
            Older rows are left out. The latest {trail.entries.length} are
            shown, and the audit log has the rest.
          </p>
        )}
        {trail.entries.length === 0 ? (
          <p className="text-body-sm text-fg-muted">
            Nothing about this record is in the audit log yet.
          </p>
        ) : (
          <ol className="flex flex-col divide-y divide-border">
            {trail.entries.map((entry) => (
              <li key={entry.id} className="flex flex-col gap-1 py-3">
                <p className="text-body-sm [overflow-wrap:anywhere] text-fg">
                  <span className="font-medium">{actorOf(entry)}</span>{' '}
                  <code className="break-all text-fg-muted">
                    {entry.action}
                  </code>
                </p>
                <p className="text-caption text-fg-muted">
                  {formatTime(entry.at)}. Severity:{' '}
                  {SEVERITIES[entry.severity] ?? entry.severity}.
                </p>
                {entry.changes.length > 0 && (
                  <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-caption">
                    {entry.changes.map((change) => (
                      <div key={change.field} className="contents">
                        <dt className="text-fg-muted">{change.label}</dt>
                        <dd className="[overflow-wrap:anywhere] text-fg">
                          {changeOf(change)}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  )
}
