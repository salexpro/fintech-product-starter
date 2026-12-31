'use client'

import { useEffect } from 'react'

/**
 * Makes a link to a part of the same page glide there.
 *
 * The browser does the scrolling, so the address, the focus and the
 * Back button work as they do without this. It glides for the click
 * only: `scroll-behavior: smooth` in the CSS would also glide through
 * the whole page when someone presses Back. Someone who asked their
 * device for less motion gets the jump.
 *
 * Chrome starts the scroll while it draws the next frame, not in the
 * click, and reads the setting only then. So the setting stays until the
 * frame after that one, however long a slow device takes to draw it. A
 * scroll that has started runs to its end without it.
 */
export function GlideLinks() {
  useEffect(() => {
    const { style } = document.documentElement
    let frame = 0
    // Not on popstate: a click on a link within the page fires that too
    const stop = () => {
      cancelAnimationFrame(frame)
      style.scrollBehavior = ''
    }
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element).closest('a[href^="#"]')
      if (!link) return
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      stop()
      style.scrollBehavior = 'smooth'
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(stop)
      })
    }
    document.addEventListener('click', onClick)
    return () => {
      stop()
      document.removeEventListener('click', onClick)
    }
  }, [])
  return null
}
