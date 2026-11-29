import type { MetadataRoute } from 'next'

import { SIGN_IN_PATH } from '~lib/auth/paths'
import { siteConfig } from '~lib/site'

/**
 * What search engines are asked to stay out of: the product, the ops
 * console, the demo picker, the API and sign-in. Those pages also send
 * a noindex header and tag (next.config.ts and their layouts), because
 * a path listed here can still be indexed from a link to it.
 */
export const PRIVATE_PATHS = ['/app', '/ops', '/demo', '/api', SIGN_IN_PATH]

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: PRIVATE_PATHS,
    },
    sitemap: new URL('/sitemap.xml', siteConfig.url).toString(),
  }
}
