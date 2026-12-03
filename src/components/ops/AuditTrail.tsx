import Link from 'next/link'
import { useId } from 'react'

import { Badge, Card, CardContent, CardHeader, CardTitle } from '@acme/ui'
import {
  actionWords,
  actorText,
  SEVERITY_BADGES,
} from '~components/ops/audit/audit-query'
import { formatTime } from '~components/ops/holds/holds-query'
import type { components } from '~lib/api/schema.gen'

export type AuditTrailData = components['schemas']['AuditTrail']
type Entry = AuditTrailData['entries'][number]

/**
 * One field before and after, in words. A first value, or one that did
 * not change, is shown alone.
 */
function changeOf(change: Entry['changes'][number]): string {
  if (change.before === null || change.before === change.after) {
    return change.after ?? 'None'
  }
  return `${change.before} to ${change.after ?? 'None'}`
}

const muted = 'text-body-sm text-fg-muted'

/**
 * A record's audit trail, the same on every detail page of the console:
 * who did what and when, how serious it was, and the few plain fields
 * that changed, oldest first. Each row opens its page in the audit log.
 * The API sends the trail only to the roles that read the audit log.
 * For the others it is null, and the card says so in one line.
 */
export function AuditTrail({
  trail,
  headingLevel = 'h2',
}: {
  trail: AuditTrailData | null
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
      <CardContent className="flex flex-col gap-3">
        {trail === null ? (
          <p className={muted}>Your role does not read the audit log.</p>
        ) : trail.entries.length === 0 ? (
          <p className={muted}>
            Nothing about this record is in the audit log yet.
          </p>
        ) : (
          <>
            {trail.truncated && (
              <p className={muted}>
                Only the latest rows are shown. The audit log has them all.
              </p>
            )}
            <ol className="flex flex-col divide-y divide-border">
              {trail.entries.map((entry) => (
                <AuditTrailRow key={entry.id} entry={entry} />
              ))}
            </ol>
          </>
        )}
      </CardContent>
    </Card>
  )
}

function AuditTrailRow({ entry }: { entry: Entry }) {
  const severity = SEVERITY_BADGES[entry.severity]
  return (
    <li className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0">
      <p className="text-body-sm [overflow-wrap:anywhere] text-fg">
        <Link
          href={`/ops/audit/${entry.id}`}
          className="rounded-control font-medium text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {actionWords(entry.action)}
        </Link>{' '}
        by {actorText(entry.actor)}
      </p>
      <p className="flex flex-wrap items-center gap-2 text-caption text-fg-muted">
        <span>{formatTime(entry.at)}</span>
        <Badge tone={severity.tone} size="sm">
          {severity.label}
        </Badge>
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
  )
}
