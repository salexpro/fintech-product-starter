'use client'

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

/** Where focus should go: an element by ref, or a function that finds it. */
export type FocusTarget =
  RefObject<HTMLElement | null> | (() => HTMLElement | null | undefined)

/** How long a target that has not rendered yet is waited for. */
const WAIT_MS = 5_000

const CONTROL =
  'input:not([type="hidden"]), select, textarea, button, [tabindex]:not([tabindex="-1"])'

function resolve(target: FocusTarget): HTMLElement | null {
  return (typeof target === 'function' ? target() : target.current) ?? null
}

/**
 * The first field marked `aria-invalid="true"` in a form, in page order,
 * or null. For a group marked invalid, such as a set of radio buttons,
 * the first control inside it.
 */
export function firstInvalidField(
  container: HTMLElement | null | undefined
): HTMLElement | null {
  const marked = container?.querySelector<HTMLElement>('[aria-invalid="true"]')
  if (!marked) return null
  if (marked.matches(CONTROL)) return marked
  return marked.querySelector<HTMLElement>(CONTROL) ?? marked
}

/**
 * Moves focus after an action, once the screen has rendered what the
 * action changed.
 *
 * When an action removes or disables the control that had focus, such
 * as Cancel order, Remove or Show more on the last page, the browser
 * drops focus to the page and a keyboard or screen reader user starts
 * again from the top. After an answer with field errors, focus stays on
 * the button and the error is never heard. The fix is the same: move
 * focus on purpose, to the place the person needs next.
 *
 *     const heading = useRef<HTMLHeadingElement>(null)
 *     const focusAfter = useFocusAfter()
 *
 *     // After a write that changes the record: its status heading,
 *     // which takes focus with tabIndex={-1}
 *     onSuccess: () => focusAfter(heading)
 *
 *     // After a 422: the first field it marked invalid, with its
 *     // error tied to it through aria-describedby
 *     onError: () => focusAfter(() => firstInvalidField(form.current))
 *
 * The target is looked up after each render, so one that only appears
 * with the next data still gets focus. The wait ends when focus moves,
 * when the person moves focus themselves, or after five seconds, so
 * focus never jumps long after the action.
 */
export function useFocusAfter(): (target: FocusTarget) => void {
  const pending = useRef<{
    target: FocusTarget
    from: Element | null
    until: number
  } | null>(null)
  const [, render] = useState(0)

  // After every render: the target may have just appeared
  useEffect(() => {
    const waiting = pending.current
    if (!waiting) return
    const active = document.activeElement
    const movedByPerson =
      active !== waiting.from && active !== null && active !== document.body
    if (Date.now() > waiting.until || movedByPerson) {
      pending.current = null
      return
    }
    const element = resolve(waiting.target)
    if (!element) return
    pending.current = null
    element.focus()
  })

  return useCallback((target: FocusTarget) => {
    pending.current = {
      target,
      from: typeof document === 'undefined' ? null : document.activeElement,
      until: Date.now() + WAIT_MS,
    }
    render((count) => count + 1)
  }, [])
}
