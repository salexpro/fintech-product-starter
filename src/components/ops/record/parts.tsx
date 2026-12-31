import { useId, type ReactNode } from 'react'
import { Info, TriangleAlert } from 'lucide-react'

import { Card, cn } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { Code } from '~components/ops/Code'
import { formatTime, waitedSince } from '~components/ops/format'

/** The parts the pages of records are made of. */

/** A sentence in place of what is not there, or beside what is. */
export const MUTED = 'text-body-sm text-fg-muted'

/** A link on a line of its own, such as the one under a card's facts. */
export function MoreLink({
  href,
  children,
}: {
  href: string
  children: ReactNode
}) {
  return (
    <Link
      href={href}
      className="self-start rounded-control text-body-sm text-brand-fg underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </Link>
  )
}

/** Something to know before pressing anything, over the buttons it is about. */
export function Notice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warning'
  children: ReactNode
}) {
  const Icon = tone === 'warning' ? TriangleAlert : Info
  return (
    // No box: it stands in a card already. The icon marks it.
    <div
      className={cn(
        'flex gap-2 text-body-sm',
        tone === 'warning' ? 'text-warning-100' : 'text-fg'
      )}
    >
      <span
        className={cn(
          'flex h-lh shrink-0 items-center',
          tone === 'info' && 'text-fg-muted'
        )}
      >
        <Icon aria-hidden className="size-4" />
      </span>
      <p className="min-w-0">{children}</p>
    </div>
  )
}

export interface SectionProps {
  title: string
  /** Goes to the end of the line of the title: a count, a word about it. */
  aside?: ReactNode
  /**
   * Lets its heading take focus under this id. For the actions of a record:
   * the button that had focus may be closed after them.
   */
  headingId?: string
  /** What is in it reaches the edges of the card, as a table does. */
  flush?: boolean
  className?: string
  children: ReactNode
}

/**
 * One card of a record's page, with its name on a line of its own, as the
 * lists and the cards of the home have it.
 */
export function Section({
  title,
  aside,
  headingId,
  flush = false,
  className,
  children,
}: SectionProps) {
  const ownId = useId()
  const id = headingId ?? ownId
  return (
    <Card
      padding="none"
      role="region"
      aria-labelledby={id}
      className={cn('min-w-0 overflow-hidden', className)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border px-4 py-3">
        <h2
          id={id}
          tabIndex={headingId ? -1 : undefined}
          className="rounded-control text-h4 text-fg outline-none focus-visible:ring-2 focus-visible:ring-ring in-data-aside:text-label"
        >
          {title}
        </h2>
        {aside && <div className={MUTED}>{aside}</div>}
      </div>
      <div className={cn('flex flex-col', !flush && 'gap-4 p-4')}>
        {children}
      </div>
    </Card>
  )
}

/**
 * The facts of a card, a label and a value to a line. The labels share one
 * width, so the values start under each other: in a wide card a value at
 * the far edge is hard to follow back to its label.
 */
export function Facts({
  children,
  className,
}: {
  children: ReactNode
  className?: string
}) {
  return (
    <dl
      className={cn(
        'grid grid-cols-[var(--fact,6.5rem)_minmax(0,1fr)] content-start gap-x-3 gap-y-2 text-body-sm',
        className
      )}
    >
      {children}
    </dl>
  )
}

/**
 * One fact. A value the record does not have leaves its line out: "None"
 * under six labels is six lines to read for nothing.
 */
export function Fact({
  label,
  at,
  children = at ? <When at={at} /> : null,
}: {
  label: ReactNode
  /** The value, when it is a time. */
  at?: string | null
  children?: ReactNode
}) {
  if (children === null || children === undefined || children === '') {
    return null
  }
  return (
    <div className="contents">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere] text-fg tabular-nums">
        {children}
      </dd>
    </div>
  )
}

/** A time in full. */
export function When({ at }: { at: string }) {
  return <time dateTime={at}>{formatTime(at)}</time>
}

/** A count of times, as a person says it: "Never", "Once", "5 times". */
export const times = (count: number): string =>
  count === 0 ? 'Never' : count === 1 ? 'Once' : `${String(count)} times`

/** How long ago, with the time itself in the title: "12 minutes". */
export function Since({ at }: { at: string }) {
  return (
    <time dateTime={at} title={formatTime(at)}>
      {waitedSince(at, new Date())}
    </time>
  )
}

/**
 * What a code means, and the code itself small beside it, for who looks it
 * up in the docs or in the log. A code never stands alone.
 */
export function InWords({
  words,
  code,
}: {
  words: ReactNode
  code: string | null | undefined
}) {
  return (
    <>
      {words}
      {code && (
        <>
          {' '}
          {/* In one piece, so it goes to the next line before it breaks */}
          <Code className="inline-block max-w-full text-caption text-fg-subtle">
            {code}
          </Code>
        </>
      )}
    </>
  )
}
