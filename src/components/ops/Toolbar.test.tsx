import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Toolbar } from './Toolbar'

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
