import type { Metadata } from 'next'

import { ogImagePath } from './og'
import { siteConfig } from './site'

export interface GetMetaOptions {
  /** Page title. Left out, the site name is used. */
  title?: string
  description?: string
  /** The page's path, for the canonical link and og:url. */
  path?: string
  /** Keep the page out of search results. */
  noIndex?: boolean
}

/**
 * Metadata for a page: title, description, canonical link, Open Graph
 * and Twitter cards with a generated share image.
 */
export function getMeta({
  title,
  description = siteConfig.description,
  path = '/',
  noIndex = false,
}: GetMetaOptions = {}): Metadata {
  const shareTitle = title ?? siteConfig.name
  const image = {
    url: ogImagePath({ title: shareTitle, subtitle: description }),
    width: 1200,
    height: 630,
    alt: shareTitle,
  }

  return {
    ...(title && { title }),
    description,
    alternates: { canonical: path },
    openGraph: {
      type: 'website',
      locale: 'en_US',
      siteName: siteConfig.name,
      title: shareTitle,
      description,
      url: path,
      images: [image],
    },
    twitter: {
      card: 'summary_large_image',
      title: shareTitle,
      description,
      images: [image.url],
    },
    ...(noIndex && { robots: { index: false, follow: false } }),
  }
}
