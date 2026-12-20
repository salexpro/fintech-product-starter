import Link from 'next/link'
import { ArrowRight, ArrowUpRight } from 'lucide-react'

import { Button, Typography } from '@acme/ui'
import {
  AUTHOR_ANCHOR,
  AuthorCard,
  AuthorStrip,
} from '~components/marketing/AuthorCard'
import { HeroFilm } from '~components/marketing/HeroFilm'
import { ForEngineers, WhatItHandles } from '~components/marketing/HowItIsBuilt'
import { DEMO_PATH } from '~lib/auth/paths'
import { getMeta } from '~lib/metadata'
import { siteConfig } from '~lib/site'
import { demoMode } from '~server/demo/mode'

export const metadata = getMeta({ path: '/' })

/**
 * The landing page, in the order a visitor needs it: what this is and
 * the product at work, what it handles in plain words, who built it
 * and what they offer, then the part for engineers, and the offer once
 * more at the end.
 *
 * The public demo names its author: under the first buttons, in a card
 * after the plain part, and at the end. Outside demo mode the page is
 * the starter's alone, and its first button leads to the repository.
 */
export default function HomePage() {
  // Prerendered, so the setting is read at build time, as for the banner
  const demo = demoMode()
  const { author } = siteConfig
  return (
    <>
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-16 sm:px-6 sm:py-24 lg:grid-cols-[1.2fr_1fr]">
        <div className="flex flex-col items-start gap-6">
          <Typography variant="display" className="max-w-2xl text-balance">
            A Next.js starter for fintech products
          </Typography>
          <Typography variant="body-lg" tone="muted" className="max-w-xl">
            A working money app to build your product on. Customers sign up and
            prove who they are, move money in and out, trade and convert, and
            your team reviews whatever needs a person. The parts that usually go
            wrong are already handled.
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
                <Button asChild size="lg" variant="outline">
                  <a href={`#${AUTHOR_ANCHOR}`}>Work with {author.name}</a>
                </Button>
              </div>
              <Typography variant="body-sm" tone="muted" className="max-w-xl">
                <span className="font-semibold text-fg">
                  Built by {author.name}
                </span>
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
                <Button asChild size="lg" variant="outline">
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

      <WhatItHandles />

      {/* In demo mode only. A clone that runs a demo names its own author */}
      {demo && <AuthorCard />}

      <ForEngineers />

      {demo && (
        <AuthorStrip
          moreHref={`#${AUTHOR_ANCHOR}`}
          className="mx-auto max-w-6xl px-4 pb-24 sm:px-6"
        />
      )}
    </>
  )
}
