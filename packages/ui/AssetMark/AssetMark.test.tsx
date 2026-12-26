import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { AssetMark } from './AssetMark'

const mark = (props: React.ComponentProps<typeof AssetMark>) =>
  render(<AssetMark {...props} />).container.firstElementChild!

describe('AssetMark', () => {
  it('has the symbol of the asset, or else the first letter of its code', () => {
    expect(mark({ code: 'USD', symbol: '$' })).toHaveTextContent(/^\$$/)
    expect(mark({ code: 'ACUSD' })).toHaveTextContent(/^A$/)
  })

  it('is hidden from a screen reader: the row writes the name beside it', () => {
    expect(mark({ code: 'USD' })).toHaveAttribute('aria-hidden', 'true')
  })

  it('tells the kinds apart, in sizes that do not shrink', () => {
    const kinds = (['fiat', 'stablecoin', 'equity'] as const).map(
      (kind) => mark({ code: 'X', kind }).className
    )
    expect(new Set(kinds).size).toBe(3)
    expect(mark({ code: 'X', size: 'lg' })).toHaveClass('size-11', 'shrink-0')
  })
})
