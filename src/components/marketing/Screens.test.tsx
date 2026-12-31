import { render, screen, within } from '@testing-library/react'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { SCREEN_SIZES, screenPath, type ScreenSize } from './screen-files'
import { Screens, SIDES } from './Screens'

const SIZES = Object.keys(SCREEN_SIZES) as ScreenSize[]

describe('the two sides of the product, on the landing page', () => {
  it('has every picture it names, for each width and theme', () => {
    for (const { name } of SIDES) {
      for (const size of SIZES) {
        for (const theme of ['light', 'dark'] as const) {
          const path = screenPath(name, size, theme)
          // Tests run from the root of the repository
          expect(existsSync(join(process.cwd(), 'public', path)), path).toBe(
            true
          )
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
