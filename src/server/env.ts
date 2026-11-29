import 'server-only'

import { z } from 'zod'

import {
  describeIssues,
  EnvError,
  findPlaceholders,
  parsePublicEnv,
  publicEnvSchema,
  withoutEmpty,
  type PublicEnv,
} from '~lib/env'

/** The database docker-compose.yml starts, for local development. */
export const LOCAL_DATABASE_URL = 'postgres://acme:acme@localhost:5432/acme'

/** Server settings. Read them through serverEnv(), never process.env. */
export const serverEnvSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  /** Vercel Web Analytics on the marketing pages. */
  ANALYTICS_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  /**
   * Postgres connection string. Read it through databaseUrl(), which
   * falls back to the local database outside production.
   */
  DATABASE_URL: z
    .url({
      protocol: /^postgres(ql)?$/,
      error: 'must be a postgres:// connection string',
    })
    .optional(),
  /**
   * Most connections one instance of the app opens. Keep it small on
   * serverless, where every instance has its own pool.
   */
  DATABASE_POOL_MAX: z.coerce
    .number({ error: 'must be a whole number from 1 to 50' })
    .int({ error: 'must be a whole number from 1 to 50' })
    .min(1, { error: 'must be a whole number from 1 to 50' })
    .max(50, { error: 'must be a whole number from 1 to 50' })
    .default(5),
})

export type ServerEnv = z.infer<typeof serverEnvSchema>

const checkedNames = [
  ...Object.keys(serverEnvSchema.shape),
  ...Object.keys(publicEnvSchema.shape),
]

export function parseServerEnv(
  source: Record<string, string | undefined>
): ServerEnv {
  const result = serverEnvSchema.safeParse(withoutEmpty(source))
  if (!result.success) {
    throw new EnvError(
      `Invalid server environment: ${describeIssues(result.error)}`
    )
  }
  return result.data
}

/**
 * Checks every setting the app reads. In production it also refuses
 * values that still look like placeholders, so a half-configured deploy
 * fails at boot instead of at the first request. Errors name the
 * variables and never print their values.
 */
export function validateEnv(
  source: Record<string, string | undefined> = process.env
): ServerEnv & PublicEnv {
  const server = parseServerEnv(source)
  const pub = parsePublicEnv(source)

  if (server.NODE_ENV === 'production') {
    const placeholders = findPlaceholders(source, checkedNames)
    if (placeholders.length > 0) {
      throw new EnvError(
        `Refusing to start in production: ${placeholders.join(', ')} still ${
          placeholders.length === 1 ? 'looks' : 'look'
        } like a placeholder. Set real values.`
      )
    }
  }

  return { ...server, ...pub }
}

let cached: ServerEnv | undefined

/** The parsed server settings, read once. */
export function serverEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env)
  return cached
}

/**
 * The database to connect to. Development and tests fall back to the
 * local database, so the app runs after `docker compose up`. Production
 * never guesses: a missing value is an error.
 */
export function databaseUrl(env: ServerEnv = serverEnv()): string {
  if (env.DATABASE_URL) return env.DATABASE_URL
  if (env.NODE_ENV === 'production') {
    throw new EnvError('DATABASE_URL is not set')
  }
  return LOCAL_DATABASE_URL
}

/**
 * validateEnv() for server boot: on a bad setting it prints the reason
 * and stops the process, so the server never starts half configured.
 */
export function validateEnvOrExit() {
  try {
    validateEnv()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
