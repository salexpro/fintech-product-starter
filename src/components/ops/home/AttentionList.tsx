import { ChevronRight, CircleCheck } from 'lucide-react'

import { Badge, cn, EmptyState } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { waitedSince } from '~components/ops/format'
import type { Urgency } from '~domain/ops/attention'

import type { AttentionItem } from './attention'
import { BarOnALine } from './BarOnALine'

const BADGES = {
  now: { tone: 'danger', label: 'Now' },
  urgent: { tone: 'warning', label: 'Urgent' },
  waiting: null,
} as const satisfies Record<Urgency, { tone: string; label: string } | null>

/** The room of a line, and of the bars that stand where one will be. */
const LINE = 'flex flex-col gap-1 px-4 py-3 pr-12 sm:h-11 sm:py-0 sm:pr-4'

/** The same columns for the heading and every line, from sm up. */
const COLUMNS =
  'sm:grid sm:grid-cols-[12.5rem_minmax(0,1fr)_4rem_3.5rem_6.5rem_1rem] sm:items-center sm:gap-x-4'

function UrgencyBadge({ urgency }: { urgency: Urgency }) {
  const badge = BADGES[urgency]
  return (
    badge && (
      <Badge tone={badge.tone} size="sm">
        {badge.label}
      </Badge>
    )
  )
}

function Line({ item, now }: { item: AttentionItem; now: Date }) {
  const { count, since, urgency } = item
  const age = since && waitedSince(since.toISOString(), now)
  return (
    <Link
      href={item.href}
      className={cn(
        LINE,
        'relative outline-none',
        'transition-colors duration-(--duration-fast) ease-standard hover:bg-surface-hover',
        'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
        COLUMNS
      )}
    >
      <span className="flex items-center gap-2 font-medium text-fg">
        {item.name}
        <span className="sm:hidden">
          <UrgencyBadge urgency={urgency} />
        </span>
      </span>
      <span className="hidden truncate text-fg-muted sm:block" title={item.why}>
        {item.why}
      </span>
      <span className="hidden sm:block">
        <UrgencyBadge urgency={urgency} />
      </span>
      <span className="hidden text-right text-fg tabular-nums sm:block">
        {count}
        {count !== null && <span className="sr-only"> waiting</span>}
      </span>
      <span className="hidden text-right text-fg-muted tabular-nums sm:block">
        {age && <span className="sr-only">The oldest: </span>}
        {age}
      </span>
      {/* On a phone: both in a few words, under the name */}
      <span className="text-fg-muted sm:hidden">
        {[
          count !== null && `${count} waiting`,
          age && `oldest ${age.toLowerCase()}`,
        ]
          .filter(Boolean)
          .join(', ') || item.why}
      </span>
      <ChevronRight
        aria-hidden
        className="absolute top-1/2 right-4 size-4 -translate-y-1/2 text-fg-subtle sm:static sm:translate-y-0"
      />
    </Link>
  )
}

const CARD =
  'overflow-hidden rounded-card border border-border bg-surface text-body-sm shadow-card'

/** The name of the list, and of its columns while it has lines. */
function Heading({ columns }: { columns: boolean }) {
  return (
    <div className={cn('border-b border-border px-4 py-3', COLUMNS)}>
      <h2 id="needs-attention" className="col-span-3 text-h4 text-fg">
        Needs attention
      </h2>
      {columns &&
        ['Waiting', 'Oldest'].map((heading) => (
          <span
            key={heading}
            aria-hidden
            className="hidden text-right text-caption font-medium text-fg-muted sm:block"
          >
            {heading}
          </span>
        ))}
    </div>
  )
}

/**
 * What needs a person, one line for each queue that is not empty, the most
 * urgent first and then the oldest. Each leads to its list. The order is
 * attentionItems'. When nothing is there it says so, once.
 */
export function AttentionList({
  items,
  now,
}: {
  items: readonly AttentionItem[]
  now: Date
}) {
  return (
    <section aria-labelledby="needs-attention" className={CARD}>
      <Heading columns={items.length > 0} />
      {items.length > 0 ? (
        <ul className="divide-y divide-border">
          {items.map((item) => (
            <li key={item.id}>
              <Line item={item} now={now} />
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={<CircleCheck />}
          title="Nothing needs attention"
          description="Every queue your role reads is empty."
        />
      )}
    </section>
  )
}

/** The list, with bars where the lines will be. */
export function AttentionPlaceholder() {
  return (
    <section aria-labelledby="needs-attention" className={CARD}>
      <Heading columns />
      <div className="divide-y divide-border">
        {[0, 1, 2, 3, 4, 5].map((index) => (
          <div key={index} className={cn(LINE, COLUMNS)}>
            <BarOnALine line="text-body-sm" className="h-3 w-32" />
            <BarOnALine line="text-body-sm" className="h-3 w-40 sm:w-64" />
          </div>
        ))}
      </div>
    </section>
  )
}
