import { describe, expect, it } from 'vitest'

import { getMeta } from './metadata'
import { siteConfig } from './site'

describe('getMeta', () => {
  it('builds share cards from the title and description', () => {
    const meta = getMeta({
      title: 'Pricing',
      description: 'What it costs',
      path: '/pricing',
    })

    expect(meta.title).toBe('Pricing')
    expect(meta.description).toBe('What it costs')
    expect(meta.alternates?.canonical).toBe('/pricing')
    expect(meta.openGraph).toMatchObject({
      title: 'Pricing',
      url: '/pricing',
      images: [
        {
          url: '/api/og?title=Pricing&subtitle=What+it+costs',
          width: 1200,
          height: 630,
        },
      ],
    })
    expect(meta.twitter).toMatchObject({ card: 'summary_large_image' })
    expect(meta.robots).toBeUndefined()
  })

  it('leaves the title to the layout and uses the site name on cards', () => {
    const meta = getMeta()
    expect(meta.title).toBeUndefined()
    expect(meta.description).toBe(siteConfig.description)
    expect(meta.openGraph?.title).toBe(siteConfig.name)
  })

  it('can keep a page out of search results', () => {
    expect(getMeta({ noIndex: true }).robots).toEqual({
      index: false,
      follow: false,
    })
  })
})
