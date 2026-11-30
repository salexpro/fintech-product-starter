import type { ComponentProps, ReactNode } from 'react'
import { cva } from 'class-variance-authority'
import { Check, TriangleAlert, X } from 'lucide-react'

import { cn } from '../lib/cn'
import { TimelineTime } from './TimelineTime'

/** Where a step stands. */
export const TIMELINE_TONES = [
  /** Finished, and it went well. */
  'done',
  /** Under way now. One step at most. */
  'current',
  /** Not reached yet. */
  'upcoming',
  /** Finished, and it did not go through. */
  'failed',
  /** Waiting for someone: a review, a missing document. */
  'attention',
] as const

export type TimelineTone = (typeof TIMELINE_TONES)[number]

export interface TimelineStep {
  /** Unique in the list. */
  id: string
  title: ReactNode
  /** A sentence under the title. */
  description?: ReactNode
  /** When it happened: a Date, or an ISO string as an API sends it. */
  at?: Date | string
  tone: TimelineTone
}

/** What a screen reader says before the title, so the tone is not colour alone. */
const TONE_LABELS: Record<TimelineTone, string> = {
  done: 'Done',
  current: 'In progress',
  upcoming: 'Not started',
  failed: 'Failed',
  attention: 'Needs attention',
}

export const timelineMarkerVariants = cva(
  'relative z-10 grid size-6 shrink-0 place-items-center rounded-pill [&_svg]:size-3.5',
  {
    variants: {
      tone: {
        done: 'bg-success-10 text-success-100',
        current: 'border-2 border-brand bg-surface text-brand',
        upcoming: 'border border-border-strong bg-surface text-fg-subtle',
        failed: 'bg-danger-10 text-danger-100',
        attention: 'bg-warning-10 text-warning-100',
      },
    },
  }
)

function Mark({ tone }: { tone: TimelineTone }) {
  switch (tone) {
    case 'done':
      return <Check />
    case 'failed':
      return <X />
    case 'attention':
      return <TriangleAlert />
    case 'current':
      return (
        <span className="size-2 rounded-pill bg-current motion-safe:animate-pulse" />
      )
    case 'upcoming':
      return null
  }
}

export interface TimelineProps extends Omit<ComponentProps<'ol'>, 'children'> {
  /** The steps, first to last. */
  steps: readonly TimelineStep[]
  /** BCP 47 locale for the times. Defaults to en-US. */
  locale?: string
  /**
   * IANA time zone for the times, such as Europe/Lisbon. Every time is
   * then written in it, on the server and in the browser.
   *
   * Left out, a time is for the viewer's own zone. A list drawn on the
   * server shows it in UTC, with the zone named, until the page is
   * live in the browser, and in the viewer's zone from then on. Either
   * way the browser writes the text once it is live, in its own words.
   */
  timeZone?: string
  /**
   * Replaces how a time is written. What it returns is shown as it is,
   * on the server and in the browser, so the zone is the caller's to
   * choose.
   *
   * One that uses Intl, in a list drawn by a client component, has the
   * risk the default avoids: the server and the browser can word the
   * same time differently (Safari and Node do), and React then fails
   * the hydration. Format on one side only, or leave it out.
   */
  formatTime?: (at: Date) => ReactNode
  /** Other words for the tones, as a screen reader says them. */
  toneLabels?: Partial<Record<TimelineTone, string>>
}

/**
 * The steps of something that takes a while, first to last: what is
 * done, what is under way and what is still to come.
 *
 * It is an ordered list. The step under way carries
 * `aria-current="step"`, and every step says its tone in words to a
 * screen reader, so nothing depends on colour or on the mark.
 *
 * It shows what it is given and decides nothing: which steps there
 * are, what they are called and how each one stands is the caller's
 * to say.
 */
export function Timeline({
  steps,
  locale = 'en-US',
  timeZone,
  formatTime,
  toneLabels,
  className,
  ...props
}: TimelineProps) {
  return (
    <ol className={cn('flex flex-col', className)} {...props}>
      {steps.map((step, index) => {
        const last = index === steps.length - 1
        const at =
          step.at === undefined
            ? null
            : step.at instanceof Date
              ? step.at
              : new Date(step.at)
        const validTime = at !== null && !Number.isNaN(at.getTime())

        return (
          <li
            key={step.id}
            data-tone={step.tone}
            aria-current={step.tone === 'current' ? 'step' : undefined}
            className={cn('relative flex gap-3', !last && 'pb-6')}
          >
            {!last && (
              <span
                aria-hidden
                data-connector
                className="absolute top-6 bottom-0 left-3 w-px -translate-x-1/2 bg-border"
              />
            )}
            <span
              aria-hidden
              className={timelineMarkerVariants({ tone: step.tone })}
            >
              <Mark tone={step.tone} />
            </span>
            <div className="flex min-w-0 flex-col gap-0.5 pt-0.5">
              <p
                className={cn(
                  // A long word, such as a chain address, breaks
                  // anywhere rather than widen a phone screen
                  'text-label wrap-anywhere',
                  step.tone === 'upcoming' ? 'text-fg-muted' : 'text-fg'
                )}
              >
                <span className="sr-only">
                  {`${toneLabels?.[step.tone] ?? TONE_LABELS[step.tone]}: `}
                </span>
                {step.title}
              </p>
              {step.description && (
                <p className="text-body-sm wrap-anywhere text-fg-muted">
                  {step.description}
                </p>
              )}
              {validTime ? (
                formatTime ? (
                  <time
                    dateTime={at.toISOString()}
                    className="text-caption text-fg-subtle"
                  >
                    {formatTime(at)}
                  </time>
                ) : (
                  <TimelineTime
                    dateTime={at.toISOString()}
                    locale={locale}
                    timeZone={timeZone}
                    className="text-caption text-fg-subtle"
                  />
                )
              ) : (
                // Not a time this can read: shown as it was given
                typeof step.at === 'string' && (
                  <span className="text-caption text-fg-subtle">{step.at}</span>
                )
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
