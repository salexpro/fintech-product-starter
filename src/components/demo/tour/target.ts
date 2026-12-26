'use client'

import { useEffect } from 'react'

import type { TourTarget } from './words'

/** What the words of the tour can name: something to press, or a heading. */
const NAMED: Record<TourTarget['at'], string> = {
  middle: 'button, [role="radio"]',
  top: 'h1, h2, h3',
}

/** How long the page may take to show it. Its data comes after the page. */
const WAIT_MS = 10_000

const words = (element: Element) =>
  (element.textContent ?? '').replace(/\s+/g, ' ').trim()

/**
 * The first thing on the page whose words start with this name. A button
 * that moves money goes on with how much, such as "Send 25.00 ACUSD". A
 * heading that starts the same is not taken for the button.
 */
export function findNamed(
  { name, at }: TourTarget,
  root: ParentNode = document.getElementById('main') ?? document
): HTMLElement | null {
  return (
    [...root.querySelectorAll<HTMLElement>(NAMED[at])].find((element) =>
      words(element).startsWith(name)
    ) ?? null
  )
}

/** Whether it is on screen, clear of the bar over it and of its lower edge. */
function isInSight(element: HTMLElement, { at }: TourTarget): boolean {
  const { top, bottom } = element.getBoundingClientRect()
  const bar = document.querySelector('[data-tour-bar]')
  const from = bar?.getBoundingClientRect().bottom ?? 0
  // Under a heading there has to be room for what it is about
  const to = at === 'top' ? window.innerHeight / 2 : window.innerHeight - 72
  return top >= from && bottom <= to
}

const lessMotion = () =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Draws the eye to something to press: a ring around it that fades, three
 * times. With less motion the ring stands still and goes. The animation
 * leaves nothing behind on an element that belongs to the page.
 */
function ring(element: HTMLElement) {
  const at = (width: number, opacity: number) => ({
    outline: `${width}px solid color-mix(in oklab, var(--color-ring) ${opacity}%, transparent)`,
    outlineOffset: '2px',
  })
  element.animate?.(
    lessMotion() ? [at(3, 100), at(3, 100)] : [at(2, 100), at(10, 0)],
    lessMotion() ? 3_000 : { duration: 1_100, iterations: 3 }
  )
}

/**
 * Takes the visitor to what a step is about, once, when its page opens:
 * scrolls there if it is out of sight, and marks it if it is something
 * to press. A visitor who has scrolled or typed meanwhile is left where
 * they are.
 */
export function useTourTarget(target: TourTarget | undefined, page: string) {
  const { name, at } = target ?? {}
  useEffect(() => {
    if (!name || !at) return
    let busy = false
    const onBusy = () => {
      busy = true
    }
    const show = () => {
      const element = findNamed({ name, at })
      if (!element) return false
      if (!busy && !isInSight(element, { name, at })) {
        element.scrollIntoView({
          behavior: lessMotion() ? 'auto' : 'smooth',
          block: at === 'top' ? 'start' : 'center',
        })
      }
      if (at === 'middle') ring(element)
      return true
    }
    if (show()) return

    const observer = new MutationObserver(() => {
      if (show()) stop()
    })
    const timer = setTimeout(() => stop(), WAIT_MS)
    const events = ['wheel', 'touchmove', 'keydown'] as const
    for (const event of events) {
      window.addEventListener(event, onBusy, { passive: true, once: true })
    }
    const stop = () => {
      observer.disconnect()
      clearTimeout(timer)
      for (const event of events) window.removeEventListener(event, onBusy)
    }
    observer.observe(document.body, { childList: true, subtree: true })
    return stop
  }, [name, at, page])
}
