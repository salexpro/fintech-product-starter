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

/** The landing page, and nothing else, by name. */
const LANDING_PAGE = '/$'

/**
 * A robots rule matches any path that starts with it, so "/app" alone
 * would also shut out /apple-icon.png. Each private path is matched as
 * a whole segment instead, as the headers in next.config.ts do: the path
 * itself ($ ends a rule), anything under it, and the path with a query.
 */
function rulesFor(path: string) {
  return [`${path}$`, `${path}/`, `${path}?`]
}

export default function robots(): MetadataRoute.Robots {
  return {
    // Everything not listed is allowed anyway. The landing page is named
    // all the same, and as "/$" rather than "/": a crawler that takes
    // the first rule that matches would stop at "Allow: /" and never
    // read the rest, and "/$" matches the landing page only.
    rules: {
      userAgent: '*',
      allow: LANDING_PAGE,
      disallow: PRIVATE_PATHS.flatMap(rulesFor),
    },
    sitemap: new URL('/sitemap.xml', siteConfig.url).toString(),
  }
}
