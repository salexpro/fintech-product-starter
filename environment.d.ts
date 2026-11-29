// Types for the variables the app reads. Parse them through
// src/server/env.ts (server) and src/lib/env.ts (public) instead of
// reading process.env directly.
declare namespace NodeJS {
  interface ProcessEnv {
    ANALYTICS_ENABLED?: 'true' | 'false'
    NEXT_PUBLIC_SITE_URL?: string
  }
}
