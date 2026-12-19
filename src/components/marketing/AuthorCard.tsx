import { ArrowUpRight, Check } from 'lucide-react'

import { Badge, Button, Typography } from '@acme/ui'
import { siteConfig } from '~lib/site'

/**
 * On the landing page of the public demo, after the part in plain
 * words and before the part for engineers: who built the starter, what
 * they do for a product, and how to reach them. The words
 * are in siteConfig, and the page shows this in demo mode only. A
 * clone that runs a demo of its own changes them to its own author.
 */
export function AuthorCard() {
  const { author } = siteConfig
  return (
    <section
      aria-labelledby="author-title"
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6"
    >
      <div className="relative grid gap-10 overflow-hidden rounded-card border border-brand/50 bg-surface p-6 shadow-card sm:p-10 lg:grid-cols-[1.15fr_1fr] lg:items-center">
        <div
          aria-hidden
          className="pointer-events-none absolute -top-32 -right-24 size-96 rounded-full bg-brand/25 blur-3xl"
        />
        <div className="relative flex flex-col items-start gap-5">
          <Badge tone="brand">Built by {author.name}</Badge>
          <Typography id="author-title" variant="h1" as="h2">
            {author.pitch}
          </Typography>
          <Typography variant="body-lg" tone="muted" className="max-w-xl">
            {author.about}
          </Typography>
          <div className="flex flex-wrap gap-3">
            <Button asChild size="lg">
              <a href={author.callUrl} target="_blank" rel="noreferrer">
                Book a call
                <ArrowUpRight aria-hidden />
              </a>
            </Button>
            <Button asChild size="lg" variant="outline">
              {/* In this tab and with the referrer, so the author's site sees who came from here */}
              <a href={author.url}>{author.url.replace('https://', '')}</a>
            </Button>
          </div>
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
        </div>
      </div>
    </section>
  )
}
