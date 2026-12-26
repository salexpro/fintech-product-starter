import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { CustomerName, RowLink, Waited } from './list-parts'

const CUSTOMER = 'c0ffee00-0000-4000-8000-00000000abcd'

describe('CustomerName', () => {
  it('names the customer, and has the whole id in the title', () => {
    render(
      <CustomerName
        id={CUSTOMER}
        name="Jordan Lee"
        href={`/ops/transfers?view=all&customer=${CUSTOMER}`}
      />
    )
    const link = screen.getByRole('link', { name: 'Jordan Lee' })
    expect(link).toHaveAttribute('title', CUSTOMER)
    expect(link).toHaveAttribute(
      'href',
      `/ops/transfers?view=all&customer=${CUSTOMER}`
    )
    expect(link).not.toHaveTextContent('c0ffee')
  })

  it('has the short id of a customer nothing names', () => {
    render(<CustomerName id={CUSTOMER} name={null} href="/ops/orders" />)
    expect(screen.getByRole('link')).toHaveTextContent('c0ffee…abcd')
  })
})

describe('Waited', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-03-02T12:00:00.000Z') })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['2026-03-02T11:59:30.000Z', 'Just now'],
    ['2026-03-02T11:15:00.000Z', '45 minutes'],
    ['2026-03-01T06:00:00.000Z', '30 hours'],
    ['2026-02-20T12:00:00.000Z', '10 days'],
  ])('says how long ago %s was', (since, words) => {
    render(<Waited since={since} />)
    const time = screen.getByText(words)
    expect(time).toHaveAttribute('datetime', since)
    // The moment itself, for who needs it
    expect(time.title).toMatch(/2026/)
  })
})

describe('RowLink', () => {
  it('stays the link its row follows on a click', () => {
    render(
      <RowLink href="/ops/orders/1" className="underline" data-row-link="">
        AAPL
      </RowLink>
    )
    const link = screen.getByRole('link', { name: 'AAPL' })
    expect(link).toHaveAttribute('href', '/ops/orders/1')
    expect(link).toHaveAttribute('data-row-link')
    expect(link).toHaveClass('underline')
  })
})
