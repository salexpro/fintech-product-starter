import { siteConfig } from './site'

export const OG_TITLE_MAX = 80
export const OG_SUBTITLE_MAX = 140

// Control characters, which have no place in a share image
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g

function clean(value: string | null | undefined, max: number) {
  if (!value) return undefined
  const text = value.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

export interface OgParams {
  title: string
  subtitle?: string
}

/** Reads and caps the share image's text from its query string. */
export function readOgParams(searchParams: URLSearchParams): OgParams {
  return {
    title: clean(searchParams.get('title'), OG_TITLE_MAX) ?? siteConfig.name,
    subtitle: clean(searchParams.get('subtitle'), OG_SUBTITLE_MAX),
  }
}

/** The share image path for a page, relative to the site URL. */
export function ogImagePath({ title, subtitle }: Partial<OgParams>) {
  const params = new URLSearchParams()
  if (title) params.set('title', title)
  if (subtitle) params.set('subtitle', subtitle)
  const query = params.toString()
  return query ? `/api/og?${query}` : '/api/og'
}
