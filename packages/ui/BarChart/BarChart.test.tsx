import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BarChart, type BarChartBar } from './BarChart'

const day = (id: string, up: number, down: number, tick?: string) => ({
  id,
  up,
  down,
  reading: { label: `Mar ${id}`, up: `$${up}.00`, down: `$${down}.00` },
  tick,
})

const week: BarChartBar[] = [
  day('1', 100, 0, '1'),
  day('2', 0, 0),
  day('3', 300, 200, '3'),
  day('4', 0, 50, '4'),
]

function Chart(props: Partial<ComponentProps<typeof BarChart>>) {
  return (
    <BarChart
      bars={week}
      names={{ up: 'In', down: 'Out' }}
      label="Money in and out, by day"
      barName="Day"
      summary={{ label: 'Last 4 days', up: '$400.00', down: '$250.00' }}
      formatTick={(value) => `$${value}`}
      height={100}
      {...props}
    />
  )
}

const slider = () => screen.getByRole('slider')

/** The line above the bars: what it is of, and the two values. */
const above = (container: HTMLElement) =>
  container.querySelector('[data-slot="reading"]')!.textContent

afterEach(() => vi.restoreAllMocks())

describe('BarChart', () => {
  it('has a table with every value, for a screen reader', () => {
    render(<Chart />)
    const table = screen.getByRole('table', {
      name: 'Money in and out, by day',
    })
    const rows = within(table)
      .getAllByRole('row')
      .map((row) => [...row.children].map((cell) => cell.textContent))
    expect(rows).toEqual([
      ['Day', 'In', 'Out'],
      ['Mar 1', '$100.00', '$0.00'],
      ['Mar 2', '$0.00', '$0.00'],
      ['Mar 3', '$300.00', '$200.00'],
      ['Mar 4', '$0.00', '$50.00'],
    ])
  })

  it('reads the sums, and with the keyboard one bar after the other', async () => {
    const user = userEvent.setup()
    const { container } = render(<Chart />)
    expect(above(container)).toBe('Last 4 daysIn$400.00Out$250.00')
    expect(slider()).toHaveAccessibleName('Day')
    await user.tab()
    // From the last, which is today
    expect(slider()).toHaveFocus()
    expect(above(container)).toBe('Mar 4In$0.00Out$50.00')
    await user.keyboard('{ArrowLeft}')
    expect(above(container)).toBe('Mar 3In$300.00Out$200.00')
    expect(slider()).toHaveAttribute('aria-valuenow', '3')
    expect(slider()).toHaveAttribute(
      'aria-valuetext',
      'Mar 3: In $300.00, Out $200.00'
    )
    await user.tab()
    expect(above(container)).toBe('Last 4 daysIn$400.00Out$250.00')
  })

  it('keeps the room of the widest reading, so the bars stay where they are', () => {
    const { container } = render(<Chart />)
    const roomFor = (index: number) =>
      [
        ...container.querySelectorAll('.invisible .inline-grid')[index]
          .children,
      ].map((one) => one.getAttribute('data-words'))
    expect(roomFor(0)).toEqual([
      'Last 4 days',
      'Mar 1',
      'Mar 2',
      'Mar 3',
      'Mar 4',
    ])
    expect(roomFor(1)).toEqual(['$400.00', '$100.00', '$0.00', '$300.00'])
    expect(roomFor(2)).toEqual(['$250.00', '$0.00', '$200.00', '$50.00'])
    // The words themselves are there once, for whoever searches the page
    expect(container.textContent!.match(/Last 4 days/g)).toHaveLength(1)
  })

  it('goes to the ends, stops there, and leaves other keys to the page', () => {
    render(<Chart />)
    const press = (key: string) => fireEvent.keyDown(slider(), { key })
    expect(press('Home')).toBe(false)
    press('ArrowDown')
    expect(slider()).toHaveAttribute('aria-valuenow', '1')
    press('ArrowUp')
    expect(slider()).toHaveAttribute('aria-valuenow', '2')
    press('End')
    press('ArrowRight')
    expect(slider()).toHaveAttribute('aria-valuenow', '4')
    expect(press('Tab')).toBe(true)
  })

  it('reads the bar under the pointer, up to both edges', () => {
    const { container } = render(<Chart />)
    vi.spyOn(slider(), 'getBoundingClientRect').mockReturnValue({
      left: 100,
      width: 400,
    } as DOMRect)
    fireEvent.pointerMove(slider(), { clientX: 199 })
    expect(above(container)).toMatch(/^Mar 1/)
    fireEvent.pointerMove(slider(), { clientX: 201 })
    expect(above(container)).toMatch(/^Mar 2/)
    fireEvent.pointerMove(slider(), { clientX: 500 })
    expect(above(container)).toMatch(/^Mar 4/)
    fireEvent.pointerMove(slider(), { clientX: 90 })
    expect(above(container)).toMatch(/^Mar 1/)
    fireEvent.pointerLeave(slider())
    expect(above(container)).toMatch(/^Last 4 days/)
  })

  it('draws a bar for each value above zero, and none for zero', () => {
    render(<Chart />)
    const bars = (fill: string) =>
      slider().querySelectorAll(`rect.${fill}`).length
    expect(bars('fill-brand-fg')).toBe(2)
    expect(bars('fill-border-strong')).toBe(2)
  })

  it('shows a small amount next to a large one', () => {
    render(<Chart bars={[day('1', 90_000, 0), day('2', 1, 1)]} />)
    const heights = [
      ...slider().querySelectorAll<SVGSVGElement>('svg svg'),
    ].map((bar) => Number(bar.getAttribute('height')))
    expect(heights).toHaveLength(3)
    expect(Math.min(...heights)).toBe(2)
  })

  it('writes the axis without a sign, since the side says which is which', () => {
    const { container } = render(<Chart />)
    const axis = container.querySelector('.relative.w-8')!
    expect([...axis.children].map((mark) => mark.textContent)).toEqual([
      '$400',
      '$200',
      '$0',
      '$200',
    ])
  })

  it('draws only the line when nothing moved', () => {
    render(<Chart bars={[day('1', 0, 0), day('2', 0, 0)]} />)
    expect(slider().querySelectorAll('rect')).toHaveLength(0)
    expect(slider().querySelectorAll('line')).toHaveLength(1)
    expect(slider()).toHaveAttribute(
      'aria-valuetext',
      'Mar 2: In $0.00, Out $0.00'
    )
  })

  it('has nothing without a bar, and reads one that is there when some go', () => {
    const { container, rerender } = render(<Chart />)
    fireEvent.keyDown(slider(), { key: 'End' })
    rerender(<Chart bars={week.slice(0, 2)} />)
    expect(slider()).toHaveAttribute('aria-valuenow', '2')
    expect(above(container)).toMatch(/^Mar 2/)
    rerender(<Chart bars={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('is the same on the server, so nothing moves when it comes alive', async () => {
    const container = document.createElement('div')
    container.innerHTML = renderToString(<Chart />)
    document.body.append(container)
    const server = container.innerHTML
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    let root: ReturnType<typeof hydrateRoot> | undefined
    try {
      await act(async () => {
        root = hydrateRoot(container, <Chart />, {
          onRecoverableError: (error) => console.error(error),
        })
      })
      expect(errors).not.toHaveBeenCalled()
      expect(container.innerHTML).toBe(server)
    } finally {
      act(() => root?.unmount())
      container.remove()
    }
  })
})
