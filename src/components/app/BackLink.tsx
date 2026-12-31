import { ArrowLeft } from 'lucide-react'

import { AppLink } from '~components/app/AppLink'

/** The way back over the title of a page: "All transfers". */
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <AppLink
      inMenu
      href={href}
      // Taller than its words, for the thumb, and in nobody's way
      className="-my-2 inline-flex items-center gap-2 self-start rounded-sm py-2 text-label text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ArrowLeft aria-hidden className="size-4" />
      {label}
    </AppLink>
  )
}
