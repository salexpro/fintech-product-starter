'use client'

import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type RefObject,
} from 'react'

/**
 * The height of the content that was on screen last, shared by the panels of
 * a set of tabs. Each panel is a new element, and without this one that loads
 * would not know how high the one before it was.
 */
export const LastHeight = createContext<RefObject<number> | null>(null)

const css = (value: CSSProperties['minHeight']) =>
  typeof value === 'number' ? `${value}px` : (value ?? '')

/**
 * Keeps the height of what was there while the next content loads, so the
 * page under it moves once at most, and not to the placeholder and back.
 */
export function useKeptHeight(
  isLoading: boolean,
  minHeight: CSSProperties['minHeight']
) {
  const box = useRef<HTMLDivElement>(null)
  const own = useRef(0)
  const sharedRef = useContext(LastHeight)

  // After every render, since any of them can change the height
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const last = own.current || (sharedRef?.current ?? 0)
    const kept = isLoading && last > 0
    element.style.height = kept ? `${last}px` : ''
    element.style.overflow = kept ? 'hidden' : ''
    // The smallest height is for a first look: what was there may be less
    element.style.minHeight = kept ? '0px' : css(minHeight)
    if (!isLoading) {
      own.current = element.offsetHeight
      if (sharedRef) sharedRef.current = element.offsetHeight
    }
  })
  return box
}
