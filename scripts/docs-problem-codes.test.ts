import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { DEMO_SWITCH_NOTE } from '~domain/demo/limits'
import { publicEnvSchema } from '~lib/env'
import { PROBLEM_CODES } from '~lib/api/problem'
import { serverEnvSchema } from '~server/env'

// The docs name the codes the API answers with, and a reader searches the
// code for them. A misspelt one sends them nowhere, so every code the
// docs name has to be one the API has (PROBLEM_CODES).
//
// A name counts as a code when it follows a status, as in "409
// `STALE_RECORD`", or when it starts with DEMO_ and is not a setting or
// a constant of the code. Other names in capitals are settings,
// constants and reasons, which the docs name as well.

const repo = fileURLToPath(new URL('..', import.meta.url))

function files(dir: string, pattern: RegExp): string[] {
  return readdirSync(join(repo, dir), { withFileTypes: true }).flatMap(
    (entry) => {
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

/** The names of the code's own constants, which the docs may name too. */
const CONSTANTS = new Set(
  files('src', /\.tsx?$/).flatMap((path) =>
    [
      ...readFileSync(join(repo, path), 'utf8').matchAll(
        /export const ([A-Z][A-Z0-9_]+)/g
      ),
    ].map((match) => match[1])
  )
)

const CODES = new Set<string>(PROBLEM_CODES)
const NOT_CODES = new Set<string>([
  ...CONSTANTS,
  ...Object.keys(serverEnvSchema.shape),
  ...Object.keys(publicEnvSchema.shape),
  DEMO_SWITCH_NOTE,
])

/** Every code the docs name that the API does not have, with where. */
function unknownCodesIn(text: string, file: string): string[] {
  const found: string[] = []
  text.split('\n').forEach((line, index) => {
    for (const match of line.matchAll(
      /(\b[1-5]\d\d\s+)?`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`/g
    )) {
      const [, status, name] = match
      const isCode =
        status !== undefined ||
        (name.startsWith('DEMO_') && !NOT_CODES.has(name))
      if (isCode && !CODES.has(name)) found.push(`${file}:${index + 1} ${name}`)
    }
  })
  return found
}

describe('the problem codes the docs name', () => {
  it('are each a code the API answers with', () => {
    const unknown = DOCS.flatMap((file) =>
      unknownCodesIn(
        readFileSync(join(repo, file), 'utf8'),
        relative('.', file)
      )
    )
    expect(unknown).toEqual([])
  })

  it('catches a misspelt code, after a status or by its DEMO_ start', () => {
    expect(
      unknownCodesIn(
        [
          'Refused with 403 `DEMO_PERSON_FIXED`, as it should be.',
          'Refused with `DEMO_PERSON_SIGN_IN_FORM`, which does not exist.',
          'Answers 409 `STALE_RECORDS` for an old copy.',
          'Set `DEMO_MODE` to `on`, and read `DEMO_WRITE_BUDGET`.',
        ].join('\n'),
        'example.md'
      )
    ).toEqual([
      'example.md:2 DEMO_PERSON_SIGN_IN_FORM',
      'example.md:3 STALE_RECORDS',
    ])
  })
})
