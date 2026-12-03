import type { MetadataRoute } from 'next'

import { siteConfig } from '~lib/site'

/**
 * The pages meant to be found: the marketing pages, which today is the
 * landing page. The product, the ops console, the demo picker and
 * sign-in stay out, as robots.txt asks (src/app/robots.ts).
 */
export const marketingPaths = ['/']

export default function sitemap(): MetadataRoute.Sitemap {
  return marketingPaths.map((path) => ({
    url: new URL(path, siteConfig.url).toString(),
    changeFrequency: 'weekly',
    priority: path === '/' ? 1 : 0.7,
  }))
}
