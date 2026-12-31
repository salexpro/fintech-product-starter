import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { MoneyFigures } from './MoneyFigures'
import type { OpsMoney } from './overview-query'

const money: Required<OpsMoney> = {
  settled: {
    today: { in: '1250.00', out: '300.50' },
    yesterday: { in: '1000.00', out: '1300.50' },
    days: [],
  },
  held: { now: '75.00', yesterday: '75.00' },
  difference: { now: '12.34', yesterday: '0.00', breaks: 2 },
}

/** Each figure as it reads, by the link that names it. */
const figures = () =>
  screen
    .getAllByRole('link')
    .map((link) => [
      link.textContent,
      link.getAttribute('href'),
      ...Array.from(
        link.closest('div')!.querySelectorAll('dd'),
        (value) => value.textContent
      ),
    ])

describe('MoneyFigures', () => {
  it('has each figure next to the same time yesterday, and leads to what is behind it', () => {
    render(<MoneyFigures money={money} />)
    expect(figures()).toEqual([
      [
        'Money in today',
        '/ops/transfers?view=all&kind=deposit',
        '$1,250.00',
        '+$250.00 vs yesterday',
      ],
      [
        'Money out today',
        '/ops/transfers?view=all&kind=withdrawal',
        '$300.50',
        '\u2212$1,000.00 vs yesterday',
      ],
      ['Held for a person', '/ops/holds', '$75.00', 'Same as yesterday'],
      [
        '2 differences with the bank',
        '/ops/reconciliation?view=breaks',
        '$12.34',
        '+$12.34 vs yesterday',
      ],
    ])
  })

  it('has only the figures the role reads', () => {
    const { rerender } = render(<MoneyFigures money={{ held: money.held }} />)
    expect(figures().map(([label]) => label)).toEqual(['Held for a person'])

    rerender(
      <MoneyFigures
        money={{ settled: money.settled, difference: money.difference }}
      />
    )
    expect(figures().map(([label]) => label)).toEqual([
      'Money in today',
      'Money out today',
      '2 differences with the bank',
    ])
  })

  it.each([
    [0, 'Differences with the bank'],
    [1, '1 difference with the bank'],
  ])('counts the breaks the amount is in: %i', (breaks, label) => {
    render(
      <MoneyFigures
        money={{ difference: { now: '0.00', yesterday: '0.00', breaks } }}
      />
    )
    expect(figures().map(([name]) => name)).toEqual([label])
  })
})
