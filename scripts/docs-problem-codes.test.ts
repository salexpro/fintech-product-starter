import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { WEBHOOK_OUTCOMES } from '~domain/integrations/webhooks'
import { publicEnvSchema } from '~lib/env'
import { PROBLEM_CODES } from '~lib/api/problem'
import { serverEnvSchema } from '~server/env'

// The docs name the codes the API answers with, and a reader searches the
// code for them. A misspelt one sends them nowhere.
//
// So every name in capitals the docs put in backticks, with or without
// an underscore, has to be something the repository knows: a problem
// code the API has (PROBLEM_CODES), the name of an exported constant, a
// setting the code reads, a reason or state the code writes as a string,
// or one of the few words on the list below. Test and spec files do not
// count.

const repo = fileURLToPath(new URL('..', import.meta.url))

function files(dir: string, pattern: RegExp): string[] {
  return readdirSync(join(repo, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      if (entry.name === 'node_modules') return []
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return files(path, pattern)
      return pattern.test(entry.name) ? [path] : []
    }
  )
}

const DOCS = [
  'README.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  ...files('docs', /\.md$/),
]

const CODE = [
  ...files('src', /\.tsx?$/),
  ...files('scripts', /\.(ts|mjs)$/),
  ...files('test', /\.ts$/),
  ...files('.github', /\.ya?ml$/),
  'playwright.config.ts',
  'playwright.demo.config.ts',
]

const read = (path: string) => readFileSync(join(repo, path), 'utf8')
const all = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((match) => match[1])

/** Words in capitals the docs name that the code does not hold as such. */
const NOT_IN_THE_CODE = [
  // SQL, as the docs about the database name it
  'CHECK',
  'LISTEN',
  'SET',
  'TRUNCATE',
  'UNIQUE',
  'UPDATE',
  // Read by the identity library itself, not by the app
  'BETTER_AUTH_SECRETS',
  // Why a chat did not take an alert (src/server/providers/alerts/webhook.ts)
  ...WEBHOOK_OUTCOMES.map((outcome) => outcome.toUpperCase()),
  ...[403, 404, 429].map((status) => `HTTP_${status}`),
]

/**
 * A test or a spec file. What it names is no evidence the app has it:
 * a test can name a code the app does not have, as this file does.
 */
const isTestFile = (path: string) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)

/** The names in capitals a file of the repository holds, none for a test. */
function namesHeldBy(path: string, text: string): string[] {
  if (isTestFile(path)) return []
  return [
    // Exported constants
    ...all(text, /export const ([A-Z][A-Z0-9_]+)/g),
    // Settings, as the code, the test helpers and the workflows read them
    ...all(text, /\b(?:env|vars|secrets)\.([A-Z][A-Z0-9_]+)/g),
    // Reasons, states and other codes the code writes as strings
    ...all(text, /'([A-Z][A-Z0-9_]+)'/g),
  ]
}

/** Every name the docs may give, from these files of the repository. */
function knownNamesOf(
  files: readonly { path: string; text: string }[]
): Set<string> {
  return new Set<string>([
    ...PROBLEM_CODES,
    ...Object.keys(serverEnvSchema.shape),
    ...Object.keys(publicEnvSchema.shape),
    ...NOT_IN_THE_CODE,
    ...files.flatMap(({ path, text }) => namesHeldBy(path, text)),
  ])
}

const KNOWN = knownNamesOf(CODE.map((path) => ({ path, text: read(path) })))

/** Every name in capitals the docs put in backticks that is not known. */
function unknownNamesIn(
  text: string,
  file: string,
  known: ReadonlySet<string>
): string[] {
  const found: string[] = []
  text.split('\n').forEach((line, index) => {
    for (const [, name] of line.matchAll(/`([A-Z][A-Z0-9_]{2,})`/g)) {
      if (!known.has(name)) found.push(`${file}:${index + 1} ${name}`)
    }
  })
  return found
}

describe('the names in capitals the docs give', () => {
  it('are each a code, a constant, a setting or a reason the repository has', () => {
    const unknown = DOCS.flatMap((file) =>
      unknownNamesIn(read(file), relative('.', file), KNOWN)
    )
    expect(unknown).toEqual([])
  })

  it('catches a misspelt code, with an underscore or without', () => {
    expect(
      unknownNamesIn(
        [
          'An old copy is answered 409 `STALE_RECORD`.',
          'An old copy is answered 409 `STALE_RECORDS`, which does not exist.',
          'Refused with `DEMO_PERSON_SIGN_IN_FORM`, which does not exist.',
          'A refusal is `FORBIDEN`, misspelt, and `FORBIDDEN` is not.',
          'Set `DEMO_MODE`, and read `DEMO_WRITE_BUDGET`.',
        ].join('\n'),
        'example.md',
        KNOWN
      )
    ).toEqual([
      'example.md:2 STALE_RECORDS',
      'example.md:3 DEMO_PERSON_SIGN_IN_FORM',
      'example.md:4 FORBIDEN',
    ])
  })

  it('takes no code from a test or a spec, which may name a code the app never answers with', () => {
    const known = knownNamesOf([
      {
        path: 'src/server/example.ts',
        text: "return { status: 409, code: 'EXAMPLE_IN_THE_APP' }",
      },
      {
        path: 'src/server/example.test.ts',
        text: "expect(problem.code).toBe('EXAMPLE_ONLY_IN_A_TEST')",
      },
      {
        path: 'test/e2e/example.spec.ts',
        text: "export const EXAMPLE_ONLY_IN_A_SPEC = 'EXAMPLE_ONLY_IN_A_SPEC'",
      },
    ])
    expect(
      unknownNamesIn(
        [
          'Refused with `EXAMPLE_IN_THE_APP`.',
          'Refused with `EXAMPLE_ONLY_IN_A_TEST`.',
          'Refused with `EXAMPLE_ONLY_IN_A_SPEC`.',
        ].join('\n'),
        'example.md',
        known
      )
    ).toEqual([
      'example.md:2 EXAMPLE_ONLY_IN_A_TEST',
      'example.md:3 EXAMPLE_ONLY_IN_A_SPEC',
    ])
  })
})
