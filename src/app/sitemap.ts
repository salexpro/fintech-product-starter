import type { MetadataRoute } from 'next'

import { siteConfig } from '~lib/site'

/** Marketing pages only. The app, ops console and demo stay out. */
const marketingPaths = ['/']

export default function sitemap(): MetadataRoute.Sitemap {
  return marketingPaths.map((path) => ({
    url: new URL(path, siteConfig.url).toString(),
    changeFrequency: 'weekly',
    priority: path === '/' ? 1 : 0.7,
  }))
}
