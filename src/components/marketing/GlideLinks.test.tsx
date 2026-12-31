import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GlideLinks } from './GlideLinks'

const behavior = () => document.documentElement.style.scrollBehavior

/** A device that asks for less motion, or does not. */
function lessMotion(asked: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: asked && query.includes('prefers-reduced-motion'),
  }))
}

function page() {
  return render(
    <>
      <GlideLinks />
      <a href="#handles">
        <span>What it handles</span>
      </a>
      <a href="https://example.com/#top">Elsewhere</a>
    </>
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  lessMotion(false)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// That it really glides, and Back does not: test/e2e/demo/landing.spec.ts
describe('a link to a part of the same page', () => {
  it('glides for the click, and no longer', () => {
    page()
    expect(behavior()).toBe('')
    fireEvent.click(screen.getByText('What it handles'))
    expect(behavior()).toBe('smooth')
    // The browser starts the scroll at the end of this frame
    vi.advanceTimersToNextFrame()
    expect(behavior()).toBe('smooth')
    vi.advanceTimersToNextFrame()
    expect(behavior()).toBe('')
  })

  it('glides for a second click while the first still scrolls', () => {
    page()
    fireEvent.click(screen.getByText('What it handles'))
    vi.advanceTimersToNextFrame()
    fireEvent.click(screen.getByText('What it handles'))
    vi.advanceTimersToNextFrame()
    expect(behavior()).toBe('smooth')
    vi.advanceTimersToNextFrame()
    expect(behavior()).toBe('')
  })

  it('jumps for someone who asked for less motion', () => {
    lessMotion(true)
    page()
    fireEvent.click(screen.getByText('What it handles'))
    expect(behavior()).toBe('')
  })

  it('leaves a link to another page alone, and cleans up after itself', () => {
    const { unmount } = page()
    fireEvent.click(screen.getByText('Elsewhere'))
    expect(behavior()).toBe('')
    fireEvent.click(screen.getByText('What it handles'))
    unmount()
    expect(behavior()).toBe('')
  })
})
