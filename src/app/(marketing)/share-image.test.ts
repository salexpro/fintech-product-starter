import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { siteConfig } from '~lib/site'

// The share image of the landing page is the file opengraph-image.png
// next to page.tsx, with its alt text in opengraph-image.alt.txt.
// Next.js names it in the page's og:image and twitter:image tags.
//
// It sits next to page.tsx on purpose. getMeta sets openGraph for every
// page, and a page that sets openGraph replaces the share image of the
// folders above it. So an image file only reaches the pages in its own
// folder, and a marketing page in a new folder needs one of its own.
//
// It is a picture of the product with the starter's name drawn into
// it, made by hand from screens of the demo: no script makes it. When
// the screens it shows change, make it again. A clone replaces it with
// a picture of its own, 1200 by 630 (docs/using-it.md, "Rename the product").
const file = (name: string) =>
  readFileSync(new URL(`./${name}`, import.meta.url))

describe('the share image', () => {
  it('is a PNG of the size link previews ask for, and light enough for every one of them', () => {
    const bytes = file('opengraph-image.png')
    expect([...bytes.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]) // "PNG"
    // The PNG header stores the width and height at bytes 16 and 20
    expect(bytes.readUInt32BE(16)).toBe(1200)
    expect(bytes.readUInt32BE(20)).toBe(630)
    // The strictest preview asks for less than 600 KB. Half of that
    // leaves room, and keeps the page that links it light.
    expect(bytes.length).toBeLessThan(300_000)
  })

  it('names no author in its words: it is the same file in every build, and a clone has its own', () => {
    const alt = file('opengraph-image.alt.txt').toString('utf8')
    // The name of the product can be there, and be the company's own
    const { author, brand, name } = siteConfig
    const words = alt.replaceAll(name, '').replaceAll(brand, '')
    expect(words).not.toContain(author.name)
    expect(alt).not.toMatch(/built by/i)
  })

  it('has words for those who cannot see it', () => {
    const alt = file('opengraph-image.alt.txt').toString('utf8')
    expect(alt.trim().length).toBeGreaterThan(20)
    expect(alt).not.toMatch(/\n/)
  })
})
