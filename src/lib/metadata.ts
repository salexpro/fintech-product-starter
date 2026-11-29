import type { Metadata } from 'next'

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
 * Metadata for a page: title, description, canonical link, and Open
 * Graph and Twitter cards.
 *
 * The share image is not set here. Next.js takes it from the
 * opengraph-image file in the page's folder and copies it to the Twitter
 * card. An images key here, even an empty one, would hide that file.
 */
export function getMeta({
  title,
  description = siteConfig.description,
  path = '/',
  noIndex = false,
}: GetMetaOptions = {}): Metadata {
  const shareTitle = title ?? siteConfig.name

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
    },
    twitter: {
      card: 'summary_large_image',
      title: shareTitle,
      description,
    },
    ...(noIndex && { robots: { index: false, follow: false } }),
  }
}
