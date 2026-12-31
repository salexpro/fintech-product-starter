'use client'

import { QueryClientProvider } from '@tanstack/react-query'
import { ArrowRight, Check, X } from 'lucide-react'
import { usePathname } from 'next/navigation'
import { useRef, useState } from 'react'

import { Button, cn, LoadingSpinner } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { AUTHOR_ANCHOR } from '~components/marketing/AuthorCard'
import {
  TOUR_STEPS,
  tourNow,
  type Tour,
  type TourGo,
  type TourNow,
} from '~domain/demo/tour'
import { createQueryClient } from '~lib/api/query-policy'

import { goTo } from '../navigate'
import { inDemoArea } from '../SwitchPersonLink'
import { useEnterDemo } from '../use-enter-demo'
import { useTourTarget } from './target'
import { TourText } from './TourText'
import {
  TOUR_END_WAYS,
  TOUR_PEOPLE,
  TOUR_TARGETS,
  TOUR_WAYS,
  TOUR_WORDS,
} from './words'
import { useTour } from './use-tour'
import './tour.css'

/**
 * The tour that comes along: a bar at the top of the app and the console,
 * from the start of the tour to its end. It says which step this is and
 * what to press, and has the way on as a button, which signs the visitor
 * in as the next person and opens the next screen.
 *
 * The server renders it with the page (src/app/@tour), so nothing moves
 * when it shows. It stays at the top while the page scrolls, under the
 * page's dialogs. It is in the demo's build alone.
 */
export function TourBar({ initial }: { initial: Tour }) {
  // The bar sits outside the area's own providers
  const [client] = useState(createQueryClient)
  return (
    <QueryClientProvider client={client}>
      <Bar initial={initial} />
    </QueryClientProvider>
  )
}

/** How far the tour is, along the top edge of the bar: a line per step. */
function Progress({ step, done, waiting }: TourNow) {
  const current = TOUR_STEPS.indexOf(step)
  return (
    <span aria-hidden className="absolute inset-x-0 top-0 flex gap-1">
      {TOUR_STEPS.map((each, index) => (
        <span
          key={each}
          className={cn(
            'h-0.75 grow',
            index > current ? 'bg-fg/20' : 'bg-ring',
            index === current && !done && 'opacity-50',
            index === current && waiting && 'motion-safe:animate-pulse'
          )}
        />
      ))}
    </span>
  )
}

const wide = 'w-full lg:w-auto'

function Bar({ initial }: { initial: Tour }) {
  const path = usePathname()
  const { tour, end } = useTour(initial, path)
  const { enter, pending, error } = useEnterDemo()
  const words = useRef<HTMLParagraphElement>(null)

  // Another tab went on as somebody else, and this page is still the
  // page of the person before
  const isStale = tour !== null && tour.viewer !== initial.viewer && !pending
  const now = tour && tourNow(tour, isStale ? '' : path)
  useTourTarget(now && !isStale ? TOUR_TARGETS[now.say] : undefined, path)

  if (!tour || !now || !inDemoArea(path)) return null

  const said = isStale
    ? 'You went on as somebody else in another tab, so this page is out of date.'
    : TOUR_WORDS[now.say]

  /** Opens a page: at once, or as somebody else first. */
  const way = (label: string, go: Omit<TourGo, 'way'>, then?: () => void) => {
    const inside = (
      <>
        {label}
        <ArrowRight aria-hidden />
      </>
    )
    return go.as === null && !isStale ? (
      <Button asChild className={wide}>
        <Link
          href={go.to}
          onClick={() => {
            then?.()
            // The button goes with its step. The keyboard goes on from
            // the words of the next one
            words.current?.focus()
          }}
        >
          {inside}
        </Link>
      </Button>
    ) : (
      <Button
        className={wide}
        loading={pending}
        onClick={() => {
          if (go.as === null) goTo(go.to)
          else void enter({ persona: go.as }, go.to, then)
        }}
      >
        {inside}
      </Button>
    )
  }

  return (
    <aside
      aria-label="Tour of the demo"
      data-tour-bar
      data-theme="dark"
      className="sticky top-0 z-40 border-b border-border bg-canvas text-fg shadow-raised"
    >
      <Progress {...now} />
      <div
        className={cn(
          'relative mx-auto flex flex-col gap-2 px-4 pt-3 pb-3 sm:px-6 lg:min-h-15 lg:flex-row lg:items-center lg:gap-6 lg:py-2',
          // In line with the page under it, whose console is wider
          path.startsWith('/app') ? 'max-w-5xl' : 'max-w-7xl'
        )}
      >
        <p className="flex shrink-0 flex-wrap items-center gap-x-2 pr-12 lg:flex-col lg:items-start lg:pr-0">
          <span className="flex items-center gap-1 text-label whitespace-nowrap">
            Step {TOUR_STEPS.indexOf(now.step) + 1} of {TOUR_STEPS.length}
            {now.done && ' done'}
            {now.done && <Check aria-hidden className="size-4" />}
          </span>
          {tour.viewer && (
            <span className="text-caption whitespace-nowrap text-fg/70">
              {TOUR_PEOPLE[tour.viewer]}
            </span>
          )}
        </p>
        <p
          ref={words}
          tabIndex={-1}
          aria-live="polite"
          className={cn(
            'text-body-sm text-fg/85 outline-none lg:grow',
            now.ended && 'font-semibold text-fg'
          )}
        >
          {error ?? <TourText words={said} nameClass="text-fg" />}
          {now.waiting && !isStale && !error && (
            <LoadingSpinner
              size="sm"
              label={null}
              className="ml-2 align-[-0.2em]"
            />
          )}
        </p>
        {now.ended && !isStale ? (
          <span className="flex flex-col gap-2 pt-1 sm:flex-row lg:pt-0">
            {way(
              TOUR_END_WAYS.console,
              { to: '/ops', as: tour.viewer === 'jordan' ? 'riley' : null },
              end
            )}
            <Button
              asChild
              variant="outline"
              // The kit's outline is drawn for a page, and the bar is dark
              className={cn(
                wide,
                'border-fg/50 bg-transparent text-fg hover:bg-fg/10'
              )}
            >
              <Link href={`/#${AUTHOR_ANCHOR}`} onClick={end}>
                {TOUR_END_WAYS.author}
              </Link>
            </Button>
          </span>
        ) : (
          (now.go ?? (isStale ? { to: path, as: null } : null)) && (
            <span className="pt-1 lg:pt-0">
              {way(
                isStale ? 'Continue here' : TOUR_WAYS[now.go!.way],
                now.go ?? { to: path, as: null }
              )}
            </span>
          )
        )}
        <Button
          variant="ghost"
          size="sm"
          className="absolute top-1.5 right-2 size-9 px-0 text-fg hover:bg-fg/10 lg:static lg:size-9"
          aria-label="Leave the tour"
          title="Leave the tour"
          onClick={end}
        >
          <X aria-hidden />
        </Button>
      </div>
    </aside>
  )
}
