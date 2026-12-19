import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'

import { Button } from '@acme/ui'
import AcmeMark from '~icons/acme-mark.svg'
import { siteConfig } from '~lib/site'

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-canvas/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link
          href="/"
          className="flex items-center gap-2.5 rounded-control text-h4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <AcmeMark width={28} height={28} className="text-brand" aria-hidden />
          {siteConfig.brand}
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 sm:gap-2">
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="hidden sm:inline-flex"
          >
            <a href="#handles">What it handles</a>
          </Button>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="hidden md:inline-flex"
          >
            <a href="#engineers">For engineers</a>
          </Button>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="hidden lg:inline-flex"
          >
            <a href="#next">What comes next</a>
          </Button>
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="hidden lg:inline-flex"
          >
            <a href={siteConfig.storybookUrl} target="_blank" rel="noreferrer">
              Component library
              <ArrowUpRight aria-hidden />
            </a>
          </Button>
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
