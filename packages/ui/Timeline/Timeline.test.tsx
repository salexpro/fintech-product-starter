import { act, render, screen, within } from '@testing-library/react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import type { ReactElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Timeline, TIMELINE_TONES, type TimelineStep } from './Timeline'

const steps: TimelineStep[] = [
  {
    id: 'requested',
    title: 'Deposit requested',
    description: '250.00 USD from your bank account.',
    at: '2026-03-01T10:00:00.000Z',
    tone: 'done',
  },
  {
    id: 'settling',
    title: 'Settling',
    at: new Date('2026-03-01T10:00:20.000Z'),
    tone: 'current',
  },
  { id: 'available', title: 'Available in your balance', tone: 'upcoming' },
]

const renderTimeline = (props: Partial<Parameters<typeof Timeline>[0]> = {}) =>
  render(
    <Timeline
      steps={steps}
      timeZone="UTC"
      aria-label="Deposit progress"
      {...props}
    />
  )

describe('Timeline', () => {
  it('is an ordered list with one item per step, first to last', () => {
    renderTimeline()
    const list = screen.getByRole('list', { name: 'Deposit progress' })
    expect(list.tagName).toBe('OL')
    const items = within(list).getAllByRole('listitem')
    expect(items.map((item) => item.getAttribute('data-tone'))).toEqual([
      'done',
      'current',
      'upcoming',
    ])
    expect(items[0]).toHaveTextContent('Deposit requested')
    expect(items[2]).toHaveTextContent('Available in your balance')
  })

  it('marks the step under way with aria-current, and no other', () => {
    renderTimeline()
    const [done, current, upcoming] = screen.getAllByRole('listitem')
    expect(current).toHaveAttribute('aria-current', 'step')
    expect(done).not.toHaveAttribute('aria-current')
    expect(upcoming).not.toHaveAttribute('aria-current')
  })

  it('marks no step when none is under way', () => {
    renderTimeline({
      steps: steps.map((step) => ({ ...step, tone: 'done' as const })),
    })
    for (const item of screen.getAllByRole('listitem')) {
      expect(item).not.toHaveAttribute('aria-current')
    }
  })

  it.each([
    ['done', 'Done'],
    ['current', 'In progress'],
    ['upcoming', 'Not started'],
    ['failed', 'Failed'],
    ['attention', 'Needs attention'],
  ] as const)('says the tone %s in words, before the title', (tone, words) => {
    renderTimeline({ steps: [{ id: 'one', title: 'The step', tone }] })
    const item = screen.getByRole('listitem')
    expect(item).toHaveTextContent(`${words}: The step`)
    // In words for a screen reader only. The mark is hidden from it.
    expect(screen.getByText(`${words}:`)).toHaveClass('sr-only')
    expect(item.querySelector('[aria-hidden="true"]')).not.toBeNull()
  })

  it('has words for every tone', () => {
    renderTimeline({
      steps: TIMELINE_TONES.map((tone) => ({ id: tone, title: tone, tone })),
    })
    for (const item of screen.getAllByRole('listitem')) {
      expect(item.querySelector('.sr-only')?.textContent).toMatch(/^\S.*: $/)
    }
  })

  it('takes other words for the tones', () => {
    renderTimeline({ toneLabels: { current: 'Em curso' } })
    const [done, current] = screen.getAllByRole('listitem')
    expect(current).toHaveTextContent('Em curso: Settling')
    expect(done).toHaveTextContent('Done: Deposit requested')
  })

  it('shows a description where there is one', () => {
    renderTimeline()
    const [first, second] = screen.getAllByRole('listitem')
    expect(
      within(first).getByText('250.00 USD from your bank account.')
    ).toBeVisible()
    expect(second.querySelectorAll('p')).toHaveLength(1)
  })

  it('writes a time from an ISO string and from a Date, with the exact moment in the markup', () => {
    renderTimeline()
    const [first, second, third] = screen.getAllByRole('listitem')

    const fromText = first.querySelector('time')
    expect(fromText).toHaveAttribute('datetime', '2026-03-01T10:00:00.000Z')
    expect(fromText).toHaveTextContent('Mar 1, 2026, 10:00 AM')

    const fromDate = second.querySelector('time')
    expect(fromDate).toHaveAttribute('datetime', '2026-03-01T10:00:20.000Z')

    expect(third.querySelector('time')).toBeNull()
  })

  it('writes the time in the zone and the language it is given', () => {
    renderTimeline({ timeZone: 'Asia/Tokyo', locale: 'en-GB' })
    expect(
      screen.getAllByRole('listitem')[0].querySelector('time')
    ).toHaveTextContent('1 Mar 2026, 19:00')
  })

  it('lets the caller write the time', () => {
    renderTimeline({ formatTime: (at) => `at ${at.getUTCHours()} o'clock` })
    const time = screen.getAllByRole('listitem')[0].querySelector('time')
    expect(time).toHaveTextContent("at 10 o'clock")
    expect(time).toHaveAttribute('datetime', '2026-03-01T10:00:00.000Z')
  })

  it('shows text that is not a time as it was given, without calling it one', () => {
    renderTimeline({
      steps: [
        { id: 'one', title: 'Expected', at: 'tomorrow', tone: 'upcoming' },
      ],
    })
    const item = screen.getByRole('listitem')
    expect(within(item).getByText('tomorrow')).toBeVisible()
    expect(item.querySelector('time')).toBeNull()
  })

  it('draws a line to the next step, and none after the last', () => {
    renderTimeline()
    const items = screen.getAllByRole('listitem')
    const lines = items.map((item) => item.querySelector('[data-connector]'))
    expect(lines[0]).toHaveAttribute('aria-hidden', 'true')
    expect(lines[1]).not.toBeNull()
    expect(lines[2]).toBeNull()
  })

  it('uses a different mark for done and for failed', () => {
    renderTimeline({
      steps: [
        { id: 'a', title: 'Sent', tone: 'done' },
        { id: 'b', title: 'Returned', tone: 'failed' },
      ],
    })
    const [done, failed] = screen
      .getAllByRole('listitem')
      .map((item) =>
        item.querySelector('[aria-hidden="true"]:not([data-connector])')
      )
    expect(done?.className).toContain('text-success-100')
    expect(failed?.className).toContain('text-danger-100')
    expect(done?.querySelector('svg')).not.toBeNull()
    expect(failed?.querySelector('svg')).not.toBeNull()
  })

  it('is an empty list when there are no steps', () => {
    renderTimeline({ steps: [] })
    expect(screen.getByRole('list')).toBeEmptyDOMElement()
  })

  it('takes a class name and the attributes of a list', () => {
    renderTimeline({ className: 'max-w-sm', id: 'progress' })
    const list = screen.getByRole('list')
    expect(list).toHaveClass('max-w-sm', 'flex')
    expect(list).toHaveAttribute('id', 'progress')
  })

  it('lets a long word wrap, so a phone screen does not scroll sideways', () => {
    // A chain address and a title with no place to break
    const address = `0x${'a1b2c3d4e5'.repeat(4)}`
    const title = `Withdrawal${'0123456789'.repeat(7)}`
    renderTimeline({
      steps: [
        { id: 'sent', title, description: `To ${address}`, tone: 'done' },
      ],
    })
    expect(screen.getByText(title).closest('p')).toHaveClass('wrap-anywhere')
    expect(screen.getByText(`To ${address}`)).toHaveClass('wrap-anywhere')
  })
})

describe('the time of a step, rendered on the server and in the browser', () => {
  afterEach(() => vi.unstubAllEnvs())

  const step: TimelineStep = {
    id: 'requested',
    title: 'Deposit requested',
    at: '2026-03-01T10:00:00.000Z',
    tone: 'done',
  }

  it('is in the zone of the viewer when the list is drawn in the browser', () => {
    vi.stubEnv('TZ', 'Asia/Tokyo')
    render(<Timeline steps={[step]} />)
    expect(
      screen.getByRole('listitem').querySelector('time')
    ).toHaveTextContent('Mar 1, 2026, 7:00 PM')
  })

  it("is named on the server, kept through hydration without a warning, and then the viewer's", async () => {
    // The server runs in one zone
    vi.stubEnv('TZ', 'America/New_York')
    const element = <Timeline steps={[step]} />
    const html = renderToString(element)
    // A zone the browser can write the same way, with its name
    expect(html).toContain('Mar 1, 2026, 10:00 AM UTC')

    // The browser in another
    vi.stubEnv('TZ', 'Asia/Tokyo')
    const container = document.createElement('div')
    container.innerHTML = html
    document.body.append(container)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      let root: ReturnType<typeof hydrateRoot> | undefined
      await act(async () => {
        root = hydrateRoot(container, element, {
          onRecoverableError: (error) => console.error(error),
        })
      })
      expect(errors).not.toHaveBeenCalled()
      const time = container.querySelector('time')
      expect(time).toHaveTextContent('Mar 1, 2026, 7:00 PM')
      expect(time).toHaveAttribute('datetime', '2026-03-01T10:00:00.000Z')
      act(() => root?.unmount())
    } finally {
      errors.mockRestore()
      container.remove()
    }
  })

  it('stays in the zone it is given, on the server and after hydration', async () => {
    vi.stubEnv('TZ', 'America/New_York')
    const element = <Timeline steps={[step]} timeZone="Europe/Lisbon" />
    const html = renderToString(element)
    expect(html).toContain('Mar 1, 2026, 10:00 AM')
    expect(html).not.toContain('UTC')

    vi.stubEnv('TZ', 'Asia/Tokyo')
    const container = document.createElement('div')
    container.innerHTML = html
    document.body.append(container)
    let root: ReturnType<typeof hydrateRoot> | undefined
    await act(async () => {
      root = hydrateRoot(container, element)
    })
    expect(container.querySelector('time')).toHaveTextContent(
      'Mar 1, 2026, 10:00 AM'
    )
    act(() => root?.unmount())
    container.remove()
  })

  /**
   * Hydrates markup whose time a browser engine would write in other
   * words than the server, as Safari does ("Mar 1, 2026 at 10:00 AM"),
   * and says what React reported.
   */
  async function hydrateWithOtherWording(element: ReactElement) {
    const container = document.createElement('div')
    container.innerHTML = renderToString(element)
    const time = container.querySelector('time')!
    time.textContent = time.textContent!.replace(', 10:00', ' at 10:00')
    document.body.append(container)
    const recoverable = vi.fn()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    let root: ReturnType<typeof hydrateRoot> | undefined
    await act(async () => {
      root = hydrateRoot(container, element, {
        onRecoverableError: recoverable,
      })
    })
    const text = container.querySelector('time')?.textContent
    const logged = errors.mock.calls.length
    act(() => root?.unmount())
    errors.mockRestore()
    container.remove()
    return { recoverable, logged, text }
  }

  it("takes the browser's own wording after hydration, without an error, when the server wrote it otherwise", async () => {
    vi.stubEnv('TZ', 'Asia/Tokyo')
    const result = await hydrateWithOtherWording(<Timeline steps={[step]} />)
    expect(result.recoverable).not.toHaveBeenCalled()
    expect(result.logged).toBe(0)
    expect(result.text).toBe('Mar 1, 2026, 7:00 PM')
  })

  it('does the same in the zone it is given', async () => {
    vi.stubEnv('TZ', 'Asia/Tokyo')
    const result = await hydrateWithOtherWording(
      <Timeline steps={[step]} timeZone="Europe/Lisbon" />
    )
    expect(result.recoverable).not.toHaveBeenCalled()
    expect(result.logged).toBe(0)
    expect(result.text).toBe('Mar 1, 2026, 10:00 AM')
  })
})
