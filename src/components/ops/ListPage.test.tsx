import { render, screen } from '@testing-library/react'
import { use } from 'react'
import { describe, expect, it } from 'vitest'

import { ListPage, Toolbar } from './ListPage'

describe('ListPage', () => {
  it('says what the list is and what it is for, and has its note below it', () => {
    render(
      <ListPage
        title="Orders"
        about="Each order and where it stands."
        note={<p>Something for a visitor</p>}
      >
        <p>The rows</p>
      </ListPage>
    )
    expect(
      screen.getByRole('heading', { level: 1, name: 'Orders' })
    ).toBeVisible()
    expect(screen.getByText('Each order and where it stands.')).toBeVisible()
    const rows = screen.getByText('The rows')
    const note = screen.getByText('Something for a visitor')
    expect(rows.compareDocumentPosition(note)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
  })

  it('has its name on screen while the list still waits', () => {
    const never = new Promise<string>(() => {})
    const Rows = () => use(never)
    render(
      <ListPage title="Orders" about="Each order and where it stands.">
        <Rows />
      </ListPage>
    )
    expect(screen.getByRole('heading', { name: 'Orders' })).toBeVisible()
  })
})

describe('Toolbar', () => {
  it('has a place only for what the list has', () => {
    const { container, rerender } = render(<Toolbar tabs={<p>Views</p>} />)
    const [line] = container.firstElementChild!.children
    expect(line.children).toHaveLength(1)

    rerender(
      <Toolbar tabs={<p>Views</p>} below={<p>Of one customer</p>}>
        <p>Filters</p>
      </Toolbar>
    )
    expect(line.children).toHaveLength(2)
    expect(line.nextElementSibling).toHaveTextContent('Of one customer')
  })
})
