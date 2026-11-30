import { z } from 'zod'

/**
 * Environment helpers shared by the server and the browser, and the
 * schema for public settings (NEXT_PUBLIC_*). Next.js copies public
 * settings into the browser bundle, so they must never hold secrets.
 * Read them from ~lib/public-env; server settings live in
 * src/server/env.ts.
 */
export const publicEnvSchema = z.object({
  /** Public URL of the site, for canonical links, sitemaps and share images. */
  NEXT_PUBLIC_SITE_URL: z.url().default('http://localhost:3000'),
})

export type PublicEnv = z.infer<typeof publicEnvSchema>

export class EnvError extends Error {
  override name = 'EnvError'
}

/**
 * A setting that is a whole number, such as a pool size or a number of
 * hours. Every number the app reads from the environment goes through
 * this, never through `z.coerce.number()`.
 *
 * Coercion reads too much: " " and a tab become 0, which turned a
 * withdrawal address's cool-off off, and "0x18", "1e1" and "Infinity"
 * pass as numbers. Here the value is trimmed, blank means unset and
 * takes `fallback`, and only plain digits within `min` to `max` pass.
 * The message names the range, never the value.
 *
 *     DESTINATION_COOL_OFF_HOURS: wholeNumber({
 *       min: 0, max: 720, fallback: 24, unit: 'hours',
 *     })
 */
export function wholeNumber({
  min,
  max,
  fallback,
  unit,
}: {
  min: number
  max: number
  fallback: number
  /** Said in the message: "a whole number of hours". */
  unit?: string
}) {
  const error = `must be a whole number${unit ? ` of ${unit}` : ''} from ${min} to ${max}`
  const digits = z
    .string()
    .regex(/^\d+$/, { error })
    .transform(Number)
    .pipe(z.number().int({ error }).min(min, { error }).max(max, { error }))
  return z
    .preprocess(
      (value) =>
        typeof value === 'string' ? value.trim() || undefined : value,
      digits.optional()
    )
    .transform((value) => value ?? fallback)
}

/** Treats empty strings as unset, so VAR= in a .env file means "default". */
export function withoutEmpty(source: Record<string, string | undefined>) {
  return Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== '')
  )
}

/** Lists what is wrong by variable name. Never includes the values. */
export function describeIssues(error: z.ZodError) {
  return error.issues
    .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ')
}

/**
 * True for values copied from an example file and never filled in:
 * xxx, changeme, replace-me, <your-key>, your_api_key and the like.
 */
export function isPlaceholder(value: string) {
  const text = value.trim()
  return (
    /<[^<>]*>/.test(text) ||
    /(^|[^a-z0-9])(change|replace)[-_ ]?me([^a-z0-9]|$)/i.test(text) ||
    /(^|[^a-z0-9])your[-_ ][a-z]/i.test(text) ||
    /(^|[^a-z0-9])x{3,}([^a-z0-9]|$)/i.test(text) ||
    /^(placeholder|todo|tbd|dummy)$/i.test(text)
  )
}

/** Names of the given variables whose values look like placeholders. */
export function findPlaceholders(
  source: Record<string, string | undefined>,
  names: readonly string[]
) {
  return names.filter((name) => {
    const value = source[name]
    return typeof value === 'string' && isPlaceholder(value)
  })
}

export function parsePublicEnv(
  source: Record<string, string | undefined>
): PublicEnv {
  const result = publicEnvSchema.safeParse(withoutEmpty(source))
  if (!result.success) {
    throw new EnvError(
      `Invalid public environment: ${describeIssues(result.error)}`
    )
  }
  return result.data
}
