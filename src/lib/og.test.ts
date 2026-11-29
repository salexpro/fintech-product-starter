import { describe, expect, it } from 'vitest'

import { OG_SUBTITLE_MAX, OG_TITLE_MAX, ogImagePath, readOgParams } from './og'
import { siteConfig } from './site'

const read = (query: string) => readOgParams(new URLSearchParams(query))

describe('readOgParams', () => {
  it('falls back to the site name without a title', () => {
    expect(read('')).toEqual({ title: siteConfig.name, subtitle: undefined })
  })

  it('caps the title at 80 characters', () => {
    const { title } = read(`title=${'a'.repeat(200)}`)
    expect(title).toHaveLength(OG_TITLE_MAX)
    expect(title.endsWith('…')).toBe(true)
  })

  it('caps the subtitle at 140 characters', () => {
    const { subtitle } = read(`title=Hi&subtitle=${'b'.repeat(500)}`)
    expect(subtitle).toHaveLength(OG_SUBTITLE_MAX)
  })

  it('keeps text that fits as it is', () => {
    expect(read('title=Hello&subtitle=World')).toEqual({
      title: 'Hello',
      subtitle: 'World',
    })
  })

  it('collapses whitespace and drops control characters', () => {
    expect(read('title=%20Two%0A%0Alines%09here%20').title).toBe(
      'Two lines here'
    )
  })

  it('treats a blank title as missing', () => {
    expect(read('title=%20%20').title).toBe(siteConfig.name)
  })
})

describe('ogImagePath', () => {
  it('encodes the text into the query string', () => {
    expect(ogImagePath({ title: 'Fees & limits', subtitle: 'In USD' })).toBe(
      '/api/og?title=Fees+%26+limits&subtitle=In+USD'
    )
  })

  it('has no query without text', () => {
    expect(ogImagePath({})).toBe('/api/og')
  })
})
