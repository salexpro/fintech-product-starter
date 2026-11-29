// Types for the variables the app reads. Parse them through
// src/server/env.ts (server) and src/lib/env.ts (public) instead of
// reading process.env directly.
declare namespace NodeJS {
  interface ProcessEnv {
    ANALYTICS_ENABLED?: 'true' | 'false'
    DATABASE_URL?: string
    DATABASE_POOL_MAX?: string
    AUTH_PROVIDER?: 'better-auth' | 'auth0' | 'clerk'
    AUTH_SECRET?: string
    AUTH_SIGN_UP_ENABLED?: 'true' | 'false'
    STEP_UP_ENFORCEMENT?: 'on' | 'off'
    VERCEL_GIT_COMMIT_SHA?: string
    NEXT_PUBLIC_SITE_URL?: string
  }
}
