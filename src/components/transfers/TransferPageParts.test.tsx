import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { DemoMoneyNote } from './TransferPageParts'

describe('DemoMoneyNote', () => {
  it('names the mock bank under a bank transfer', () => {
    render(<DemoMoneyNote />)
    expect(screen.getByText(/The bank is a mock/)).toBeInTheDocument()
  })

  it('names what a send to an address goes through as well, where there is one', () => {
    render(<DemoMoneyNote sendsToAddresses />)
    const note = screen.getByText(/This is a demo/)
    expect(note).toHaveTextContent(/bank/)
    expect(note).toHaveTextContent(/ACUSD/)
    expect(note).toHaveTextContent(/no real money/)
  })
})
