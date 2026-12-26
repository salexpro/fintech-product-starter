import type { ReactNode } from 'react'

/** A card's picture. It says nothing the words beside it do not say. */
export function IconTile({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="grid size-10 shrink-0 place-items-center rounded-control bg-brand-subtle text-brand-fg [&_svg]:size-5"
    >
      {children}
    </span>
  )
}
