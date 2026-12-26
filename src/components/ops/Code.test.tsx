import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Code } from './Code'

/** The text a line could end with: the parts between the breaks offered. */
function partsOf(element: HTMLElement) {
  const copy = element.cloneNode(true) as HTMLElement
  for (const at of copy.querySelectorAll('wbr')) at.replaceWith('\n')
  return copy.textContent.split('\n')
}

describe('an id or a code in the console', () => {
  it('offers a break after each separator, and nowhere inside a word', () => {
    render(<Code>SCREENING_COUNTERPARTY_WATCHED</Code>)
    const code = screen.getByText('SCREENING_COUNTERPARTY_WATCHED')
    expect(code.tagName).toBe('CODE')
    expect(partsOf(code)).toEqual(['SCREENING_', 'COUNTERPARTY_', 'WATCHED'])
  })

  it.each([
    ['deposit.initiated.reverted', ['deposit.', 'initiated.', 'reverted']],
    [
      '32ba093c-df9b-4b70-85f3-f67f69eb2800',
      ['32ba093c-', 'df9b-', '4b70-', '85f3-', 'f67f69eb2800'],
    ],
    ['cust:c0ffee', ['cust:', 'c0ffee']],
    ['plain', ['plain']],
  ])('breaks %s between its parts', (text, parts) => {
    render(<Code>{text}</Code>)
    expect(partsOf(screen.getByText(text))).toEqual(parts)
  })

  it('still breaks a part that is too long by itself, so a phone never scrolls sideways', () => {
    render(<Code>0123456789abcdef0123456789abcdef0123456789abcdef</Code>)
    const code = screen.getByText(
      '0123456789abcdef0123456789abcdef0123456789abcdef'
    )
    expect(code).toHaveClass('[overflow-wrap:anywhere]')
    // Not the rule that cuts every word at the end of the line
    expect(code).not.toHaveClass('break-all')
  })
})
