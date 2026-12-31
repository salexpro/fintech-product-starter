import { Badge } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { formatTime } from '~components/ops/format'
import {
  actionWords,
  actorText,
  SEVERITY_BADGES,
} from '~components/ops/audit/audit-query'
import {
  ChangeInWords,
  namesOf,
  shownChanges,
} from '~components/ops/record/ChangeValue'
import { MUTED, Section } from '~components/ops/record/parts'
import type { components } from '~lib/api/schema.gen'

export type AuditTrailData = components['schemas']['AuditTrail']
type Entry = AuditTrailData['entries'][number]

/**
 * A record's audit trail, the same on every detail page of the console:
 * who did what and when, how serious it was, and the few plain fields
 * that changed, oldest first. Each row opens its page in the audit log.
 * The API sends the trail only to the roles that read the audit log.
 * For the others it is null, and the card says so in one line.
 */
export function AuditTrail({ trail }: { trail: AuditTrailData | null }) {
  if (trail === null || trail.entries.length === 0) {
    return (
      <Section title="Audit trail">
        <p className={MUTED}>
          {trail === null
            ? 'Your role does not read the audit log.'
            : 'Nothing about this record is in the audit log yet.'}
        </p>
      </Section>
    )
  }
  // A row keeps the ids of the people in it, and the answer says who they are
  const names = namesOf(
    trail.entries.flatMap(({ actor, people }) => [actor, ...(people ?? [])])
  )
  return (
    <Section title="Audit trail" flush>
      {trail.truncated && (
        <p className={`border-b border-border px-4 py-3 ${MUTED}`}>
          Only the latest rows are shown. The audit log has them all.
        </p>
      )}
      <ol className="flex flex-col divide-y divide-border">
        {trail.entries.map((entry) => (
          <AuditTrailRow key={entry.id} entry={entry} names={names} />
        ))}
      </ol>
    </Section>
  )
}

function AuditTrailRow({
  entry,
  names,
}: {
  entry: Entry
  names: ReadonlyMap<string, string>
}) {
  const severity = SEVERITY_BADGES[entry.severity]
  const { asset, changes } = shownChanges(entry.changes)
  return (
    <li className="flex flex-col gap-1 px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-body-sm [overflow-wrap:anywhere] text-fg">
            <Link
              href={`/ops/audit/${entry.id}`}
              className="rounded-control font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              {actionWords(entry.action)}
            </Link>{' '}
            by {actorText(entry.actor)}
          </p>
          {/* Most rows are of the everyday kind: only the others say so */}
          {severity.tone !== 'neutral' && (
            <Badge tone={severity.tone} size="sm">
              {severity.label}
            </Badge>
          )}
        </div>
        <time dateTime={entry.at} className="text-caption text-fg-muted">
          {formatTime(entry.at)}
        </time>
      </div>
      {changes.length > 0 && (
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-caption">
          {changes.map((change) => (
            <div key={change.field} className="flex min-w-0 gap-2">
              <dt className="shrink-0 text-fg-muted">{change.label}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere] text-fg">
                <ChangeInWords
                  change={change}
                  asset={asset?.after}
                  names={names}
                />
              </dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  )
}
