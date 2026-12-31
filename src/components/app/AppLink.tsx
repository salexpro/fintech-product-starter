'use client'

import Link, { useLinkStatus } from 'next/link'
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type FocusEvent,
  type PointerEvent,
} from 'react'
import { createPortal } from 'react-dom'

import { forgetOldPages } from '~lib/after-write'

/**
 * Long enough to tell a pointer or a focus that stops at a link from one that
 * passes, and a finger that presses from one that scrolls.
 */
const INTENT_MS = 60

/**
 * A link to another page of the signed-in areas.
 *
 * The page it leads to is read, data and all, as soon as somebody is about
 * to press it: the pointer or the focus stops there, or a finger is down. So
 * most pages are there by the time of the click. Until the next page is
 * there, the one on screen stays, and nothing takes its place. If that is
 * more than a moment, a line at the top says that it is on its way.
 *
 * To read a page ahead draws all of it on the server. So a page must not
 * write down that it was opened while it is drawn: its browser asks for that
 * part once it is on screen, as the page of a customer does.
 *
 * What was read ahead is good for 30 seconds, and once it was opened for 30
 * more (staleTimes in next.config.ts). After a write it is not shown
 * (after-write.ts). The browser's Back shows a page as it was.
 */
export function AppLink({
  inMenu = false,
  children,
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
  onNavigate,
  ...props
}: Omit<ComponentProps<typeof Link>, 'prefetch'> & {
  /**
   * One of a few links that are always there, such as those of a menu. The
   * outline of its page is read once it is in sight: no data, and next to no
   * work. Stopping at it then goes straight for the page itself. The rows of
   * a list leave this out, since each of them would ask.
   */
  inMenu?: boolean
}) {
  const [isWanted, setIsWanted] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const want = () => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setIsWanted(true), INTENT_MS)
  }
  const forget = () => {
    clearTimeout(timer.current)
    setIsWanted(false)
  }

  return (
    <Link
      {...props}
      prefetch={isWanted ? true : inMenu ? null : false}
      onNavigate={(event) => {
        forgetOldPages()
        onNavigate?.(event)
      }}
      onPointerEnter={(event: PointerEvent<HTMLAnchorElement>) => {
        onPointerEnter?.(event)
        want()
      }}
      onPointerLeave={(event: PointerEvent<HTMLAnchorElement>) => {
        onPointerLeave?.(event)
        forget()
      }}
      onFocus={(event: FocusEvent<HTMLAnchorElement>) => {
        onFocus?.(event)
        want()
      }}
      onBlur={(event: FocusEvent<HTMLAnchorElement>) => {
        onBlur?.(event)
        forget()
      }}
    >
      {children}
      <OnItsWay />
    </Link>
  )
}

/** The line at the top while the page of this link is on its way. */
function OnItsWay() {
  const { pending } = useLinkStatus()
  if (!pending) return null
  return createPortal(
    <span
      aria-hidden
      data-slot="page-on-its-way"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 origin-left animate-on-its-way bg-brand motion-reduce:animate-appear-late forced-colors:bg-[CanvasText]"
    />,
    document.body
  )
}
