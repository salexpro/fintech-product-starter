import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const link = vi.hoisted(() => ({ pending: false }))
vi.mock('next/link', () => ({
  default: ({
    prefetch,
    onNavigate,
    children,
    href,
    ...props
  }: ComponentProps<'a'> & {
    prefetch?: boolean | null
    onNavigate?: () => void
  }) => (
    <a
      href={href}
      {...props}
      data-prefetch={String(prefetch)}
      onClick={() => onNavigate?.()}
    >
      {children}
    </a>
  ),
  useLinkStatus: () => ({ pending: link.pending }),
}))

import { knowTab, pagesAreOld } from '~lib/after-write'

import { AppLink } from './AppLink'

const theLink = () => screen.getByRole('link', { name: 'Transfers' })
const readsAhead = () => theLink().dataset.prefetch === 'true'

beforeEach(() => {
  link.pending = false
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('AppLink', () => {
  it('reads nothing ahead for being in sight, and in a menu the outline alone', () => {
    const { rerender } = render(
      <AppLink href="/app/transfers">Transfers</AppLink>
    )
    expect(theLink().dataset.prefetch).toBe('false')
    rerender(
      <AppLink href="/app/transfers" inMenu>
        Transfers
      </AppLink>
    )
    // What Next.js reads by default: down to a loading file, and there is none
    expect(theLink().dataset.prefetch).toBe('null')
  })

  it('reads the page ahead when the pointer stops at it, not when it passes', () => {
    render(<AppLink href="/app/transfers">Transfers</AppLink>)
    fireEvent.pointerEnter(theLink())
    act(() => void vi.advanceTimersByTime(30))
    fireEvent.pointerLeave(theLink())
    act(() => void vi.advanceTimersByTime(500))
    expect(readsAhead()).toBe(false)

    fireEvent.pointerEnter(theLink())
    act(() => void vi.advanceTimersByTime(100))
    expect(readsAhead()).toBe(true)
  })

  it('reads it ahead for the keyboard, when the focus stops there', () => {
    render(<AppLink href="/app/transfers">Transfers</AppLink>)
    // Somebody tabs past it
    fireEvent.focus(theLink())
    act(() => void vi.advanceTimersByTime(30))
    fireEvent.blur(theLink())
    act(() => void vi.advanceTimersByTime(500))
    expect(readsAhead()).toBe(false)

    fireEvent.focus(theLink())
    act(() => void vi.advanceTimersByTime(100))
    expect(readsAhead()).toBe(true)
  })

  it('keeps the handlers it is given', () => {
    const onPointerEnter = vi.fn()
    render(
      <AppLink href="/app/transfers" onPointerEnter={onPointerEnter}>
        Transfers
      </AppLink>
    )
    fireEvent.pointerEnter(theLink())
    expect(onPointerEnter).toHaveBeenCalledOnce()
  })

  it('forgets pages from before a write as it leaves, and not for being near', () => {
    const drop = vi.fn()
    const done = knowTab({
      dropPages: drop,
      markOld: vi.fn(),
      askAgain: vi.fn(),
    })
    pagesAreOld()
    render(<AppLink href="/app/transfers">Transfers</AppLink>)
    fireEvent.pointerEnter(theLink())
    act(() => void vi.advanceTimersByTime(100))
    expect(drop).not.toHaveBeenCalled()
    fireEvent.click(theLink())
    expect(drop).toHaveBeenCalledOnce()
    done()
  })

  it('has a line at the top only while its page is on its way', () => {
    const line = () => document.querySelector('[data-slot="page-on-its-way"]')
    const { rerender } = render(
      <AppLink href="/app/transfers">Transfers</AppLink>
    )
    expect(line()).toBeNull()
    link.pending = true
    rerender(<AppLink href="/app/transfers">Transfers</AppLink>)
    expect(line()).toHaveAttribute('aria-hidden', 'true')
  })
})
