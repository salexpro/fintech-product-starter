import Link from 'next/link'

import { formatTime } from '~components/ops/holds/holds-query'
import type { components } from '~lib/api/schema.gen'

import { actionWords, actorText } from './audit-query'

type AuditTrailEntry = components['schemas']['AuditTrailEntry']

/**
 * The audit rows of one record, oldest first: when, who, what, and the
 * plain fields that changed. Each row links to its page in the log.
 */
export function AuditTrailList({
  entries,
  truncated,
}: {
  entries: readonly AuditTrailEntry[]
  truncated: boolean
}) {
  if (entries.length === 0) {
    return (
      <p className="text-body-sm text-fg-muted">
        The audit log has nothing about this record.
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-3">
      {truncated && (
        <p className="text-body-sm text-fg-muted">
          Only the latest rows are shown. The audit log has them all.
        </p>
      )}
      <ol className="flex flex-col gap-3">
        {entries.map((entry) => (
          <li
            key={entry.id}
            className="flex flex-col gap-1 border-b border-border pb-3 last:border-b-0 last:pb-0"
          >
            <span className="text-body-sm text-fg">
              <Link
                href={`/ops/audit/${entry.id}`}
                className="rounded-control text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                {actionWords(entry.action)}
              </Link>{' '}
              by {actorText(entry.actor)}
            </span>
            <span className="text-caption text-fg-muted">
              {formatTime(entry.at)}
            </span>
            {entry.changes.length > 0 && (
              <ul className="text-caption text-fg-muted">
                {entry.changes.map((change) => (
                  <li key={change.field} className="[overflow-wrap:anywhere]">
                    {change.label}: {change.before ?? 'None'} to{' '}
                    {change.after ?? 'None'}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
    </div>
  )
}
