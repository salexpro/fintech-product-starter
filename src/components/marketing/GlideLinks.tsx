'use client'

import { useEffect } from 'react'

/** Long enough for the scroll of the click to start. It then runs to its end. */
const STARTED_MS = 100

/**
 * Makes a link to a part of the same page glide there.
 *
 * The browser does the scrolling, so the address, the focus and the
 * Back button work as they do without this. It glides for the click
 * only: `scroll-behavior: smooth` in the CSS would also glide through
 * the whole page when someone presses Back. Someone who asked their
 * device for less motion gets the jump.
 */
export function GlideLinks() {
  useEffect(() => {
    const { style } = document.documentElement
    let timer: ReturnType<typeof setTimeout> | undefined
    // Not on popstate: a click on a link within the page fires that too
    const stop = () => {
      clearTimeout(timer)
      style.scrollBehavior = ''
    }
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element).closest('a[href^="#"]')
      if (!link) return
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      stop()
      style.scrollBehavior = 'smooth'
      timer = setTimeout(stop, STARTED_MS)
    }
    document.addEventListener('click', onClick)
    return () => {
      stop()
      document.removeEventListener('click', onClick)
    }
  }, [])
  return null
}
