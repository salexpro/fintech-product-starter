import { act, render, renderHook, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { LiveRegion, useAnnounce } from './LiveRegion'

function Screen() {
  const announce = useAnnounce()
  const [shown, setShown] = useState(true)
  return (
    <>
      <button type="button" onClick={() => announce('Order placed.')}>
        Place
      </button>
      <button type="button" onClick={() => announce('Order cancelled.')}>
        Cancel
      </button>
      <button type="button" onClick={() => setShown(false)}>
        Hide
      </button>
      {shown && <p>Content</p>}
    </>
  )
}

const regions = () =>
  document.querySelectorAll('[aria-live]') as NodeListOf<HTMLElement>

describe('LiveRegion', () => {
  it('keeps one polite region mounted before anything is said', () => {
    render(
      <LiveRegion>
        <Screen />
      </LiveRegion>
    )
    expect(regions()).toHaveLength(1)
    const [region] = regions()
    expect(region).toHaveAttribute('aria-live', 'polite')
    expect(region).toHaveAttribute('role', 'status')
    expect(region).toHaveTextContent('')
  })

  it('replaces the text in the same region on each announcement', () => {
    render(
      <LiveRegion>
        <Screen />
      </LiveRegion>
    )
    const [region] = regions()
    act(() => screen.getByRole('button', { name: 'Place' }).click())
    expect(region).toHaveTextContent('Order placed.')
    act(() => screen.getByRole('button', { name: 'Cancel' }).click())
    expect(region).toHaveTextContent(/^Order cancelled\.$/)
    // The same region, still the only one
    expect(regions()).toHaveLength(1)
    expect(regions()[0]).toBe(region)
  })

  it('says the same words again as a new message', () => {
    render(
      <LiveRegion>
        <Screen />
      </LiveRegion>
    )
    const [region] = regions()
    act(() => screen.getByRole('button', { name: 'Place' }).click())
    const first = region.firstElementChild
    act(() => screen.getByRole('button', { name: 'Place' }).click())
    // A new node, so a screen reader reads it again
    expect(region.firstElementChild).not.toBe(first)
    expect(region).toHaveTextContent(/^Order placed\.$/)
  })

  it('stays mounted when the content around it changes', () => {
    render(
      <LiveRegion>
        <Screen />
      </LiveRegion>
    )
    const [region] = regions()
    act(() => screen.getByRole('button', { name: 'Hide' }).click())
    expect(regions()[0]).toBe(region)
  })

  it('is hidden from sight, not from screen readers', () => {
    render(<LiveRegion />)
    const [region] = regions()
    expect(region.className).toContain('sr-only')
    expect(region).not.toHaveAttribute('aria-hidden')
  })

  it('does nothing when no region is mounted, so a part renders alone', () => {
    const { result } = renderHook(() => useAnnounce())
    expect(() => result.current('Nobody hears this.')).not.toThrow()
  })

  it('hands out the same function on every render', () => {
    const { result, rerender } = renderHook(() => useAnnounce(), {
      wrapper: LiveRegion,
    })
    const first = result.current
    rerender()
    expect(result.current).toBe(first)
  })
})
