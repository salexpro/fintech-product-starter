import type { MetadataRoute } from 'next'

import { siteConfig } from '~lib/site'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      // The product, the ops console, the demo picker and the API are
      // not for search engines.
      disallow: ['/app', '/ops', '/demo', '/api'],
    },
    sitemap: new URL('/sitemap.xml', siteConfig.url).toString(),
  }
}
