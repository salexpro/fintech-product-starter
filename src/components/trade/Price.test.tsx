import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Price } from './Price'

describe('Price', () => {
  it('always shows the four decimals of the price scale, so it keeps its width', () => {
    render(
      <ul>
        <li>
          <Price value="128.4000" />
        </li>
        <li>
          <Price value="128.4567" />
        </li>
        <li>
          <Price value="10.0001" />
        </li>
      </ul>
    )
    expect(
      screen.getAllByRole('listitem').map((item) => item.textContent)
    ).toEqual(['$128.4000', '$128.4567', '$10.0001'])
  })
})
