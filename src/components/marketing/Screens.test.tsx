import { render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { SCREEN_SIZES, screenPath, type ScreenSize } from './screen-files'
import { Screens, SIDES } from './Screens'

const SIZES = Object.keys(SCREEN_SIZES) as ScreenSize[]

/**
 * How many pixels a webp has, from its first bytes. A browser writes the
 * extended format (https://www.rfc-editor.org/rfc/rfc9649#section-2.7).
 */
function webpSize(file: Buffer) {
  expect(file.toString('latin1', 12, 16)).toBe('VP8X')
  return {
    width: file.readUIntLE(24, 3) + 1,
    height: file.readUIntLE(27, 3) + 1,
  }
}

describe('the two sides of the product, on the landing page', () => {
  it('has every picture it names, with as many pixels as it says', () => {
    for (const { name } of SIDES) {
      for (const size of SIZES) {
        for (const theme of ['light', 'dark'] as const) {
          const path = screenPath(name, size, theme)
          // Tests run from the root of the repository
          const file = readFileSync(join(process.cwd(), 'public', path))
          expect(webpSize(file), path).toEqual(SCREEN_SIZES[size])
        }
      }
    }
  })

  it('shows each side with its words, and says what its picture shows', () => {
    render(<Screens />)
    for (const { alt, text, title } of SIDES) {
      const side = within(
        screen
          .getByRole('heading', { level: 2, name: title })
          .closest('section')!
      )
      expect(side.getByText(text)).toBeVisible()
      const picture = side.getByRole('img', { name: alt })
      // The size is known before the picture comes, so nothing jumps
      expect(picture).toHaveAttribute('width')
      expect(picture).toHaveAttribute('height')
    }
  })

  it('gives a phone the picture of a phone, in the theme of the visitor', () => {
    const { container } = render(<Screens />)
    const first = container.querySelector('picture')!
    expect(
      [...first.querySelectorAll('source')].map((source) => [
        source.getAttribute('media'),
        source.getAttribute('srcset'),
      ])
    ).toEqual([
      [
        '(min-width: 40rem) and (prefers-color-scheme: dark)',
        '/screens/customer-wide-dark.webp',
      ],
      ['(min-width: 40rem)', '/screens/customer-wide-light.webp'],
      ['(prefers-color-scheme: dark)', '/screens/customer-narrow-dark.webp'],
    ])
    expect(first.querySelector('img')).toHaveAttribute(
      'src',
      '/screens/customer-narrow-light.webp'
    )
  })

  it('leads into the demo from each side, where there is one', () => {
    const { unmount } = render(<Screens demo />)
    for (const { enter, name } of SIDES) {
      // Each to its own people, whose sections the demo page names so
      expect(screen.getByRole('link', { name: enter })).toHaveAttribute(
        'href',
        name === 'staff' ? '/demo#staff' : '/demo#customers'
      )
    }
    unmount()
    render(<Screens />)
    expect(screen.queryAllByRole('link')).toEqual([])
  })
})
