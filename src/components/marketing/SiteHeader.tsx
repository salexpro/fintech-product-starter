import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'

import { Button } from '@acme/ui'
import AcmeMark from '~icons/acme-mark.svg'
import { siteConfig } from '~lib/site'
import { demoMode } from '~server/demo/mode'

import { AUTHOR_ANCHOR } from './AuthorCard'

/**
 * The bar over the marketing pages. It carries the starter's own name:
 * the brand of the sample product is for the app behind the demo. On a
 * phone the name gives way to the links, and the mark keeps it for a
 * screen reader.
 *
 * The public demo adds the way to its author, at every width.
 *
 * The links to parts of the page are plain ones. The router's own link
 * scrolls there and leaves the keyboard's place in the bar, while a
 * plain link moves both. They work because the landing page is the one
 * page this bar is on: a second marketing page would need them whole.
 */
export function SiteHeader() {
  const demo = demoMode()
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-canvas/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link
          href="/"
          aria-label={siteConfig.name}
          className="flex items-center gap-2.5 rounded-control text-h4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <AcmeMark width={28} height={28} className="text-brand" aria-hidden />
          <span className="hidden sm:inline">{siteConfig.name}</span>
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 sm:gap-2">
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="hidden md:inline-flex"
          >
            <a href="#handles">What it handles</a>
          </Button>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="hidden lg:inline-flex"
          >
            <a href="#engineers">For engineers</a>
          </Button>
          {demo && (
            <Button asChild variant="ghost" size="sm">
              <a href={`#${AUTHOR_ANCHOR}`}>
                Work with {siteConfig.author.name}
              </a>
            </Button>
          )}
          <Button asChild variant="outline" size="sm">
            <a href={siteConfig.repoUrl} target="_blank" rel="noreferrer">
              GitHub
              <ArrowUpRight aria-hidden />
            </a>
          </Button>
        </nav>
      </div>
    </header>
  )
}
