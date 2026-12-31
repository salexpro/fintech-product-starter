import { ArrowUpRight, Check, Mail } from 'lucide-react'

import { Button, Typography } from '@acme/ui'
import { siteConfig } from '~lib/site'

/** Where the landing page's own links to the offer lead. */
export const AUTHOR_ANCHOR = 'author'

const textLink =
  'rounded-sm text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring'

/**
 * On the landing page of the public demo, after the part in plain
 * words and before the part for engineers: who built the starter, what
 * they do for a product, and how to see their work and reach them.
 * The words are in siteConfig, and the page shows this in demo mode
 * only. A clone that runs a demo of its own changes them to its own
 * author.
 */
export function AuthorCard() {
  const { author } = siteConfig
  return (
    <section
      id={AUTHOR_ANCHOR}
      aria-labelledby="author-title"
      className="mx-auto max-w-6xl scroll-mt-20 px-4 py-8 sm:px-6"
    >
      <div className="relative grid grid-cols-[minmax(0,1fr)] gap-10 overflow-hidden rounded-card border border-brand/50 bg-surface p-6 shadow-card sm:p-10 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        {/* Fainter below lg, where text and links lie over it */}
        <div
          aria-hidden
          className="pointer-events-none absolute -top-32 -right-24 size-96 rounded-full bg-brand/10 blur-3xl lg:bg-brand/25"
        />
        <div className="relative flex flex-col items-start gap-5">
          <Typography id="author-title" variant="h1" as="h2">
            Built by {author.name}
          </Typography>
          <Typography variant="body-lg" tone="muted" className="max-w-xl">
            {author.about[0]}
          </Typography>
          <Typography variant="body-lg" tone="muted" className="max-w-xl">
            {author.about[1]}
          </Typography>
          <div className="flex flex-wrap gap-3">
            <Button asChild size="lg">
              <a href={`mailto:${author.email}`}>
                <Mail aria-hidden />
                Email me
              </a>
            </Button>
            <Button asChild size="lg" variant="outline">
              <a href={author.linkedinUrl} target="_blank" rel="noreferrer">
                LinkedIn
                <ArrowUpRight aria-hidden />
              </a>
            </Button>
          </div>
          <Typography variant="body-sm" tone="muted">
            {/* The address in words too: not every computer has a mail app */}
            <a href={`mailto:${author.email}`} className={textLink}>
              {author.email}
            </a>
            , or{' '}
            <a
              href={author.callUrl}
              target="_blank"
              rel="noreferrer"
              className={textLink}
            >
              pick a time for a call
            </a>
            . More about me at{' '}
            {/* In this tab and with the referrer, so the author's site sees who came from here */}
            <a href={author.url} className={textLink}>
              {author.url.replace('https://', '')}
            </a>
            .
          </Typography>
        </div>
        <div className="relative flex flex-col gap-4">
          <Typography variant="label" tone="subtle" as="p">
            Where I help most
          </Typography>
          <ul className="flex flex-col gap-4">
            {author.helps.map((line) => (
              <li key={line} className="flex items-start gap-3">
                <span
                  aria-hidden
                  className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-pill bg-brand-subtle text-brand-fg [&_svg]:size-4"
                >
                  <Check />
                </span>
                <span className="text-body-lg text-fg">{line}</span>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-col gap-1 border-t border-border pt-4">
            <Typography variant="label" tone="subtle" as="p">
              Stack
            </Typography>
            <Typography variant="body-sm" tone="muted">
              {author.stack}
            </Typography>
          </div>
          <div className="flex flex-col gap-1">
            <Typography variant="label" tone="subtle" as="p">
              How I work
            </Typography>
            <Typography variant="body-sm" tone="muted">
              {author.terms}
            </Typography>
          </div>
        </div>
      </div>
    </section>
  )
}

/**
 * The author in one row, on the demo page, right under the tour. Demo mode
 * only, as the card above. Its buttons are outlined: the page's one
 * primary button starts the tour.
 */
export function AuthorStrip({
  moreHref,
}: {
  /** Where "How I can help" leads: the card on the landing page. */
  moreHref: string
}) {
  const { author } = siteConfig
  return (
    <section aria-label={`Built by ${author.name}`}>
      <div className="flex flex-col gap-6 rounded-card border border-border bg-surface p-6 sm:p-8 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex max-w-2xl flex-col gap-2">
          <p className="text-h4 text-fg">Built by {author.name}</p>
          <p className="text-body-sm text-fg-muted">{author.about[0]}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-3">
          <Button asChild variant="outline">
            <a href={`mailto:${author.email}`}>
              <Mail aria-hidden />
              Email me
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href={moreHref}>How I can help</a>
          </Button>
        </div>
      </div>
    </section>
  )
}
