import { parsePublicEnv } from './env'

/**
 * The parsed public settings. Next.js inlines NEXT_PUBLIC_* only where
 * they are written out in full, so each one is listed here by name.
 */
export const publicEnv = parsePublicEnv({
  NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
})
