import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import { Typography } from '@acme/ui'
import { DEMO_PATH } from '~lib/auth/paths'

import { linkClass } from './Inventory'
import { SCREEN_SIZES, screenPath, type SideName } from './screen-files'

export interface Side {
  /** Names its pictures in `public/screens`. */
  name: SideName
  title: string
  text: string
  /** What the picture shows, for someone who does not see it. */
  alt: string
  /** The way into the demo on this side of the product. */
  enter: string
}

/** The two sides of the product, each with a picture of its first screen. */
export const SIDES: readonly Side[] = [
  {
    name: 'customer',
    title: 'Your customers get an app',
    text: 'Balances, bank payments, a stablecoin and shares in one place. Each payment shows where it is and what comes next. The bank and the other vendors are simulated until you connect yours.',
    alt: "The customer's first screen: the total with a chart of the last month, what they hold, and their latest payments.",
    enter: 'Try it as a customer',
  },
  {
    name: 'staff',
    title: 'Your team gets a console',
    text: 'What needs a decision comes first. Large actions take a second person, and every decision stays on record.',
    alt: "The console's first screen: money in and out today, and a list of what needs attention, the most urgent first.",
    enter: 'Try it as staff',
  },
]

/** From this width a visitor sees the picture of a wide screen. Tailwind's `sm`. */
const WIDE_FROM = '(min-width: 40rem)'
const DARK = '(prefers-color-scheme: dark)'

/**
 * The first screen of a side. A phone gets the picture of a phone, since a
 * wide one could not be read there, and each comes in the visitor's theme.
 */
function Screen({ side }: { side: Side }) {
  const { narrow, wide } = SCREEN_SIZES
  return (
    <picture>
      <source
        media={`${WIDE_FROM} and ${DARK}`}
        srcSet={screenPath(side.name, 'wide', 'dark')}
        {...wide}
      />
      <source
        media={WIDE_FROM}
        srcSet={screenPath(side.name, 'wide', 'light')}
        {...wide}
      />
      <source
        media={DARK}
        srcSet={screenPath(side.name, 'narrow', 'dark')}
        {...narrow}
      />
      <img
        src={screenPath(side.name, 'narrow', 'light')}
        {...narrow}
        alt={side.alt}
        loading="lazy"
        decoding="async"
        className="h-auto w-full rounded-card border border-border shadow-card"
      />
    </picture>
  )
}

/**
 * What the product looks like, from both sides, right under the headline.
 * The film shows one payment go through it, and these show where people
 * spend their day.
 */
export function Screens({
  demo = false,
}: {
  /** Whether there is a demo to try it in. */
  demo?: boolean
}) {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-16 px-4 py-8 sm:px-6 sm:py-12 lg:gap-24">
      {SIDES.map((side) => (
        <section
          key={side.name}
          aria-labelledby={`side-${side.name}`}
          className="grid grid-cols-[minmax(0,1fr)] items-center gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.2fr)] lg:gap-12 lg:even:grid-cols-[minmax(0,2.2fr)_minmax(0,1fr)] lg:even:[&>:first-child]:order-last"
        >
          <div className="flex max-w-xl flex-col items-start gap-3">
            <Typography
              id={`side-${side.name}`}
              variant="h2"
              as="h2"
              className="text-balance"
            >
              {side.title}
            </Typography>
            <Typography tone="muted">{side.text}</Typography>
            {demo && (
              <Link
                // To the people of this side, further down the page
                href={`${DEMO_PATH}#${side.name === 'staff' ? 'staff' : 'customers'}`}
                className={linkClass}
              >
                {side.enter}
                <ArrowRight aria-hidden />
              </Link>
            )}
          </div>
          <Screen side={side} />
        </section>
      ))}
    </div>
  )
}
