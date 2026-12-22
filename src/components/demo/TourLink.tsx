'use client'

import Link from 'next/link'

import type { PersonaKey } from '~domain/demo/personas'

import { useEnterDemo } from './use-enter-demo'

const linkClass =
  'rounded-sm text-label text-brand-fg underline underline-offset-4 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-wait aria-disabled:opacity-60'

/**
 * The link of a tour step. It opens the screen. When the visitor is not
 * the step's person yet, it signs them in as that person first, and
 * says so: "Holds, as Riley".
 *
 * Without JavaScript it is still a link to the screen, which asks who
 * to be if nobody is signed in.
 */
export function TourLink({
  href,
  screen,
  persona,
  firstName,
  signedInAs,
}: {
  href: string
  screen: string
  persona: PersonaKey
  /**
   * The person's first name, from the page. Read from the list of people
   * here, it would bring the whole list to the browser.
   */
  firstName: string
  /** The persona the visitor is now, or null. */
  signedInAs: PersonaKey | null
}) {
  const { enter, pending, error } = useEnterDemo()

  if (signedInAs === persona) {
    return (
      <Link href={href} className={linkClass}>
        {screen}
      </Link>
    )
  }
  return (
    <span className="flex flex-col gap-1">
      <a
        href={href}
        className={linkClass}
        aria-disabled={pending || undefined}
        onClick={(event) => {
          event.preventDefault()
          void enter({ persona }, href)
        }}
      >
        {screen}, as {firstName}
      </a>
      {error && (
        <span role="alert" className="text-body-sm text-danger-100">
          {error}
        </span>
      )}
    </span>
  )
}
