import Link from 'next/link'
import { ArrowRight, ArrowUpRight } from 'lucide-react'

import { Button, Typography } from '@acme/ui'
import { AUTHOR_ANCHOR, AuthorCard } from '~components/marketing/AuthorCard'
import { HeroFilm } from '~components/marketing/HeroFilm'
import { ForEngineers, WhatItHandles } from '~components/marketing/HowItIsBuilt'
import { Screens } from '~components/marketing/Screens'
import { DEMO_PATH } from '~lib/auth/paths'
import { getMeta } from '~lib/metadata'
import { siteConfig } from '~lib/site'
import { demoMode } from '~server/demo/mode'

export const metadata = getMeta({ path: '/' })

/**
 * The landing page, in the order a visitor needs it: what this is and
 * the product at work, its two sides, what it handles in plain words, who
 * built it and what they offer, then the part for engineers.
 *
 * The public demo names its author: in a line under the first buttons,
 * in a card after the plain part, and in the last line for engineers.
 * The first screen and the bar over the page make no offer: that is the
 * card's part.
 * Outside demo mode the page is the starter's alone, and its first
 * button leads to the repository.
 */
export default function HomePage() {
  // Prerendered, so the setting is read when the page is built
  const demo = demoMode()
  const { author } = siteConfig
  return (
    <>
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-16 sm:px-6 sm:py-24 lg:grid-cols-[1.2fr_1fr]">
        <div className="flex flex-col items-start gap-6">
          <Typography variant="display" className="max-w-2xl text-balance">
            A head start for fintech products
          </Typography>
          <Typography variant="body-lg" tone="muted" className="max-w-xl">
            Bank payments, stock trading and stablecoins, with the hard part
            already built: what happens when a payment goes wrong. An app for
            your customers, and a console that keeps your team in control.
          </Typography>
          {demo ? (
            <>
              <div className="flex flex-wrap gap-3">
                <Button asChild size="lg">
                  <Link href={DEMO_PATH}>
                    Try the demo
                    <ArrowRight aria-hidden />
                  </Link>
                </Button>
                {/* On a wide screen the section starts right below, and the bar links to it */}
                <Button
                  asChild
                  size="lg"
                  variant="outline"
                  className="lg:hidden"
                >
                  <a href="#handles">See what it handles</a>
                </Button>
              </div>
              <Typography tone="muted" className="max-w-xl text-balance">
                <a
                  href={`#${AUTHOR_ANCHOR}`}
                  className="rounded-sm font-semibold text-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Built by {author.name}
                </a>
                , {author.byline}
              </Typography>
            </>
          ) : (
            <>
              <div className="flex flex-wrap gap-3">
                <Button asChild size="lg">
                  <a href={siteConfig.repoUrl} target="_blank" rel="noreferrer">
                    View on GitHub
                    <ArrowUpRight aria-hidden />
                  </a>
                </Button>
                {/* On a wide screen the section starts right below, and the bar links to it */}
                <Button
                  asChild
                  size="lg"
                  variant="outline"
                  className="lg:hidden"
                >
                  <a href="#handles">See what it handles</a>
                </Button>
              </div>
              <Typography variant="body-sm" tone="subtle">
                MIT licensed. Clone it, rename {siteConfig.brand} and build your
                product on it.
              </Typography>
            </>
          )}
        </div>
        <div className="flex justify-center lg:justify-end">
          <HeroFilm />
        </div>
      </section>

      <Screens demo={demo} />

      <WhatItHandles demo={demo} />

      {/* In demo mode only. A clone that runs a demo names its own author */}
      {demo && <AuthorCard />}

      <ForEngineers offer={demo} />
    </>
  )
}
