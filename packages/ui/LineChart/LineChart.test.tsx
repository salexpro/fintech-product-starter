import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LineChart, type ChartPoint } from './LineChart'

/** One value for each day of March, at noon. */
const daily = (...values: string[]): ChartPoint[] =>
  values.map((value, index) => ({
    at: new Date(Date.UTC(2026, 2, 1 + index, 12)).toISOString(),
    value,
  }))

/** 100.00, 101.00 and so on, a point for each day. */
const climb = (days: number) =>
  daily(...Array.from({ length: days }, (_, day) => `${100 + day}.00`))

const MARCH = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})

function Chart(props: Partial<ComponentProps<typeof LineChart>>) {
  return (
    <LineChart
      points={daily('100.00', '120.00', '90.00', '110.00')}
      label="Your total, past week"
      formatValue={(value) => `$${value}`}
      formatTime={(at) => MARCH.format(at)}
      timeTicks={(from, to) => [
        { at: from, label: 'at the very start' },
        {
          at: new Date((from.getTime() + to.getTime()) / 2),
          label: 'halfway',
        },
      ]}
      {...props}
    />
  )
}

const plot = () => screen.getByRole('slider')
const slot = (name: string, within: ParentNode = document) =>
  within.querySelector<HTMLElement>(`[data-slot="${name}"]`)
const reading = () => slot('reading')?.textContent ?? null

/** The test DOM has no layout: the plot is 200 pixels wide, from 100. */
const layOut = () =>
  vi
    .spyOn(plot(), 'getBoundingClientRect')
    .mockReturnValue({ left: 100, width: 200 } as DOMRect)

afterEach(() => vi.restoreAllMocks())

describe('LineChart', () => {
  describe('with a screen reader', () => {
    it('is a slider with a name, that says the last value and its time', () => {
      render(<Chart />)
      expect(plot()).toHaveAccessibleName('Your total, past week')
      expect(plot()).toHaveAttribute('aria-valuetext', '$110.00, Mar 4')
      expect(plot()).toHaveAttribute('aria-valuemin', '0')
      expect(plot()).toHaveAttribute('aria-valuemax', '3')
      expect(plot()).toHaveAttribute('aria-valuenow', '3')
    })

    it('has a table with the times and the values', () => {
      render(<Chart />)
      const table = screen.getByRole('table', { name: 'Your total, past week' })
      const rows = within(table)
        .getAllByRole('row')
        .map((row) => [...row.children].map((cell) => cell.textContent))
      expect(rows).toEqual([
        ['Time', 'Value'],
        ['Mar 1', '$100.00'],
        ['Mar 2', '$120.00'],
        ['Mar 3', '$90.00'],
        ['Mar 4', '$110.00'],
      ])
    })

    it('has rows from the whole of a long line, both its ends among them', () => {
      render(<Chart points={climb(28)} />)
      const times = screen
        .getAllByRole('rowheader')
        .map((cell) => cell.textContent)
      expect(times).toHaveLength(12)
      expect(new Set(times).size).toBe(12)
      expect(times[0]).toBe('Mar 1')
      expect(times[11]).toBe('Mar 28')
    })

    it('hears nothing twice: the drawing and its labels are hidden', () => {
      render(<Chart />)
      fireEvent.keyDown(plot(), { key: 'Home' })
      const isHeard = (node: Node) =>
        !node.parentElement?.closest('[aria-hidden="true"]')
      const texts: string[] = []
      const walker = document.createTreeWalker(
        screen.getByRole('figure'),
        NodeFilter.SHOW_TEXT
      )
      while (walker.nextNode()) {
        if (isHeard(walker.currentNode)) {
          texts.push(walker.currentNode.textContent ?? '')
        }
      }
      // What is left is the table, with each value once
      expect(texts.filter((text) => text === '$100.00')).toHaveLength(1)
      expect(texts).not.toContain('halfway')
    })

    it('says that another line is on its way', () => {
      const { rerender } = render(<Chart />)
      expect(plot()).not.toHaveAttribute('aria-busy')
      rerender(<Chart loading />)
      expect(plot()).toHaveAttribute('aria-busy', 'true')
      // And keeps the one it has. Only the drawing fades, not the words
      expect(plot()).toHaveAttribute('aria-valuetext', '$110.00, Mar 4')
      const faded = document.querySelectorAll('.opacity-50')
      expect(faded).toHaveLength(1)
      expect(faded[0]).toHaveAttribute('data-slot', 'drawing')
      expect(faded[0]).toHaveTextContent('')
    })
  })

  describe('with the keyboard', () => {
    it('is one stop, and is read from its end', async () => {
      const user = userEvent.setup()
      render(<Chart />)
      expect(reading()).toBeNull()
      await user.tab()
      expect(plot()).toHaveFocus()
      expect(reading()).toBe('$110.00Mar 4')
      await user.keyboard('{ArrowLeft}')
      expect(reading()).toBe('$90.00Mar 3')
      expect(plot()).toHaveAttribute('aria-valuenow', '2')
      expect(plot()).toHaveAttribute('aria-valuetext', '$90.00, Mar 3')
      await user.tab()
      expect(plot()).not.toHaveFocus()
      expect(reading()).toBeNull()
    })

    it.each([
      ['ArrowLeft', 18],
      ['ArrowDown', 18],
      ['ArrowRight', 20],
      ['ArrowUp', 20],
      ['PageDown', 9],
      ['PageUp', 27],
      ['Home', 0],
      ['End', 27],
    ])('goes with %s from point 19 to %d', (key, expected) => {
      render(<Chart points={climb(28)} />)
      // To the start, and 19 on
      fireEvent.keyDown(plot(), { key: 'Home' })
      for (let step = 0; step < 19; step += 1) {
        fireEvent.keyDown(plot(), { key: 'ArrowRight' })
      }
      expect(plot()).toHaveAttribute('aria-valuenow', '19')
      // The page must not scroll under the chart
      expect(fireEvent.keyDown(plot(), { key })).toBe(false)
      expect(plot()).toHaveAttribute('aria-valuenow', String(expected))
      expect(plot()).toHaveAttribute(
        'aria-valuetext',
        `$${100 + expected}.00, Mar ${1 + expected}`
      )
    })

    it('stops at both ends', () => {
      render(<Chart />)
      fireEvent.keyDown(plot(), { key: 'ArrowRight' })
      expect(reading()).toBe('$110.00Mar 4')
      fireEvent.keyDown(plot(), { key: 'Home' })
      fireEvent.keyDown(plot(), { key: 'ArrowLeft' })
      expect(reading()).toBe('$100.00Mar 1')
    })

    it('leaves other keys to the page', () => {
      render(<Chart />)
      expect(fireEvent.keyDown(plot(), { key: 'Tab' })).toBe(true)
      expect(fireEvent.keyDown(plot(), { key: ' ' })).toBe(true)
      expect(reading()).toBeNull()
    })
  })

  describe('with a pointer', () => {
    it('reads the nearest point, and lets go of it', () => {
      render(<Chart />)
      layOut()
      // The points stand at 100, 167, 233 and 300
      fireEvent.pointerMove(plot(), { clientX: 190 })
      expect(reading()).toBe('$120.00Mar 2')
      fireEvent.pointerMove(plot(), { clientX: 210 })
      expect(reading()).toBe('$90.00Mar 3')
      fireEvent.pointerLeave(plot())
      expect(reading()).toBeNull()
      expect(plot()).toHaveAttribute('aria-valuetext', '$110.00, Mar 4')
    })

    it('writes the reading over its point, and never past an edge', () => {
      render(<Chart />)
      layOut()
      fireEvent.pointerDown(plot(), { clientX: 100 })
      expect(slot('reading')).toHaveStyle({
        left: '0%',
        transform: 'translateX(-0%)',
      })
      fireEvent.pointerDown(plot(), { clientX: 300 })
      expect(slot('reading')).toHaveStyle({
        left: '100%',
        transform: 'translateX(-100%)',
      })
    })

    it('reads a point that is there when a shorter line comes in', () => {
      const { rerender } = render(<Chart points={climb(28)} />)
      fireEvent.keyDown(plot(), { key: 'End' })
      rerender(<Chart points={daily('7.00', '8.00')} />)
      expect(reading()).toBe('$8.00Mar 2')
      expect(plot()).toHaveAttribute('aria-valuenow', '1')
    })
  })

  describe('what it draws', () => {
    const line = () => screen.getByRole('figure').querySelector('path[stroke]')!
    const marks = () =>
      [
        ...screen
          .getByRole('figure')
          .querySelectorAll('.text-fg-subtle.absolute.right-0'),
      ].map((mark) => mark.textContent)

    it('starts the dashed line at the first value', () => {
      render(<Chart points={daily('0.00', '10.00', '5.00')} />)
      const [, first] = /^M0 ([\d.]+)L/.exec(line().getAttribute('d')!)!
      const top = slot('baseline')!.style.top
      expect(Number.parseFloat(top)).toBeCloseTo(Number(first) / 10, 1)
    })

    it('has nothing without a value', () => {
      const { container } = render(<Chart points={[]} />)
      expect(container).toBeEmptyDOMElement()
    })

    it('draws one value as a level line, and the keys stay on it', () => {
      render(<Chart points={daily('42.00')} />)
      expect(line()).toHaveAttribute('d', 'M0 500L1000 500')
      expect(marks()).toEqual(['$42.00'])
      expect(slot('dot')).toHaveStyle({ left: '100%', top: '50%' })
      expect(slot('time-axis')).toBeEmptyDOMElement()
      for (const key of ['ArrowLeft', 'PageUp', 'Home']) {
        fireEvent.keyDown(plot(), { key })
        expect(plot()).toHaveAttribute('aria-valuetext', '$42.00, Mar 1')
      }
      expect(screen.getAllByRole('rowheader')).toHaveLength(1)
    })

    it('draws a value that never moves through the middle, with one mark', () => {
      render(<Chart points={daily('0.00', '0.00', '0.00')} />)
      expect(line()).toHaveAttribute('d', 'M0 500L500 500L1000 500')
      expect(marks()).toEqual(['$0.00'])
    })

    it('draws values below zero, and leaves their sign to the caller', () => {
      render(
        <Chart
          points={daily('-120.00', '80.00', '-20.00')}
          formatValue={(value) => value.replace(/^(-?)/, '$1$')}
        />
      )
      expect(marks()).toEqual(['-$100', '$0'])
      expect(plot()).toHaveAttribute('aria-valuetext', '-$20.00, Mar 3')
      fireEvent.keyDown(plot(), { key: 'Home' })
      expect(reading()).toBe('-$120.00Mar 1')
      // Lower on screen than the end of the line
      expect(Number.parseFloat(slot('dot')!.style.top)).toBeGreaterThan(50)
    })

    it('gives a mark all of them, so they can agree on their decimals', () => {
      const formatTick = vi.fn((value: string) => value)
      render(<Chart formatTick={formatTick} />)
      expect(marks()).toEqual(['100', '120'])
      expect(formatTick).toHaveBeenCalledWith('100', ['100', '120'])
    })

    it('leaves out a time that would not fit at the edge', () => {
      render(<Chart />)
      expect(slot('time-axis')).toHaveTextContent(/^halfway$/)
    })

    it('takes its colour from a tone', () => {
      const { rerender } = render(<Chart />)
      expect(screen.getByRole('figure')).toHaveClass('text-brand-fg')
      rerender(<Chart tone="negative" />)
      expect(screen.getByRole('figure')).toHaveClass('text-negative')
      rerender(<Chart tone="positive" />)
      expect(screen.getByRole('figure')).toHaveClass('text-positive')
    })
  })

  it('is drawn by the server, and nothing moves when it comes alive', async () => {
    const element = <Chart />
    const container = document.createElement('div')
    container.innerHTML = renderToString(element)
    document.body.append(container)

    // What is not there yet is only what the browser writes: the times,
    // for the zone of the person who reads, in places that are kept
    const server = container.cloneNode(true) as HTMLElement
    expect(server.querySelector('path[stroke]')).not.toBeNull()
    expect(server).not.toHaveTextContent(/Mar \d|halfway/)
    expect(server.querySelector('table')).toBeNull()
    expect(slot('time-axis', server)).toHaveClass('h-4')

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    let root: ReturnType<typeof hydrateRoot> | undefined
    try {
      await act(async () => {
        root = hydrateRoot(container, element, {
          onRecoverableError: (error) => console.error(error),
        })
      })
      expect(errors).not.toHaveBeenCalled()
      expect(slot('time-axis', container)).toHaveTextContent('halfway')
      expect(container.querySelector('table')).not.toBeNull()

      // Take that away again, and it is what the server sent
      const live = container.cloneNode(true) as HTMLElement
      live.querySelector('table')!.parentElement!.remove()
      slot('time-axis', live)!.replaceChildren()
      live.querySelector('[role="slider"]')!.removeAttribute('aria-valuetext')
      expect(live.innerHTML).toBe(server.innerHTML)
      // The table takes no room of its own
      expect(container.querySelector('table')!.parentElement).toHaveClass(
        'sr-only'
      )
    } finally {
      act(() => root?.unmount())
      container.remove()
    }
  })
})
