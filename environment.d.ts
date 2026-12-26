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
    CRON_SECRET?: string
    KYC_PROVIDER?: string
    SCREENING_PROVIDER?: string
    RAILS_PROVIDER?: string
    CUSTODY_PROVIDER?: string
    ISSUER_PROVIDER?: string
    BROKER_PROVIDER?: string
    MARKET_DATA_PROVIDER?: string
    STATEMENTS_PROVIDER?: string
    TRAVEL_RULE_PROVIDER?: string
    EMAIL_PROVIDER?: string
    TRAVEL_RULE_EXCHANGE_FROM?: string
    TRAVEL_RULE_CONTROL_FROM?: string
    TRAVEL_RULE_ANSWER_HOURS?: string
    TRAVEL_RULE_RETENTION_DAYS?: string
    MOCK_SETTLE_SECONDS?: string
    BANK_RETURN_WINDOW_HOURS?: string
    DEPOSIT_HOLD_DAYS?: string
    RECOVERY_HOLD_HOURS?: string
    DEMO_MODE?: 'on' | 'off'
    VERCEL_GIT_COMMIT_SHA?: string
    NEXT_PUBLIC_SITE_URL?: string
  }
}
