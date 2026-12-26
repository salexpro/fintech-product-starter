import { render } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { Sparkline } from './Sparkline'

const hourly = (...values: string[]) =>
  values.map((value, index) => ({
    at: new Date(Date.UTC(2026, 2, 1, index)).toISOString(),
    value,
  }))

const draw = (...values: string[]) => {
  const { container } = render(<Sparkline points={hourly(...values)} />)
  return {
    svg: container.querySelector('svg')!,
    line: container.querySelector('path')!.getAttribute('d'),
    start: container.querySelector('line'),
  }
}

describe('Sparkline', () => {
  it('is hidden from a screen reader, for the row says the change itself', () => {
    const { svg } = draw('1.00', '2.00')
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveTextContent('')
  })

  it('draws the line, and a dashed one at the value it started from', () => {
    const { line, start } = draw('10.00', '30.00', '20.00')
    const [, y] = /^M0 ([\d.]+)L500 [\d.]+L1000 500$/.exec(line!)!
    expect(start).toHaveAttribute('x1', '0')
    expect(start).toHaveAttribute('x2', '1000')
    expect(Number(start!.getAttribute('y1'))).toBeCloseTo(Number(y), 1)
    expect(start!.getAttribute('y2')).toBe(start!.getAttribute('y1'))
  })

  it.each([
    [
      'a value that never moves',
      ['5.00', '5.00', '5.00'],
      'M0 500L500 500L1000 500',
    ],
    ['one value', ['5.00'], 'M0 500L1000 500'],
    [
      'values below zero',
      ['-1.00', '-3.00', '-2.00'],
      /^M0 [\d.]+L500 [\d.]+L1000 500$/,
    ],
  ])('draws %s', (_, values, expected) => {
    const { line } = draw(...values)
    if (typeof expected === 'string') expect(line).toBe(expected)
    else expect(line).toMatch(expected)
  })

  it('keeps its place in the row without a value', () => {
    const { svg, line, start } = draw()
    expect(svg).toHaveClass('h-8', 'w-24')
    expect(line).toBe('')
    expect(start).toBeNull()
  })

  it('is the same on the server, so nothing moves when it comes alive', () => {
    const element = (
      <Sparkline points={hourly('1.00', '3.00')} tone="positive" />
    )
    const { container } = render(element)
    const server = document.createElement('div')
    server.innerHTML = renderToString(element)
    expect(server.innerHTML).toBe(container.innerHTML)
    expect(container.querySelector('svg')).toHaveClass('text-positive')
  })
})
