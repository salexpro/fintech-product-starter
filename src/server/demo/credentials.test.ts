import { ESLint } from 'eslint'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'

import { PERSONA_PASSWORD, personaTotpSecret } from './credentials'

// The personas' password and authenticator secrets are public on
// purpose, and still must never reach a browser. Three things keep
// them on the server, and this file checks each:
//
//   1. credentials.ts imports server-only, so `next build` fails if a
//      client component imports it, however indirectly.
//   2. ESLint refuses an import of server code from src/lib and
//      src/domain, the layers that run in the browser.
//   3. No module that runs in the browser reaches src/server at all:
//      not a 'use client' file, not src/lib, and not anything either
//      of them imports. ESLint cannot see that, so this test walks the
//      imports.

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const src = join(repo, 'src')
const CREDENTIALS = join(src, 'server', 'demo', 'credentials.ts')

const isTest = (file: string) => /\.test\.tsx?$/.test(file)

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !isTest(entry.name) ? [path] : []
  })
}

const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/**
 * What a file loads when it runs. `import type` and `export type` are
 * left out: the compiler removes them, so they load nothing.
 */
function importsOf(file: string): string[] {
  const code = withoutComments(readFileSync(file, 'utf8')).replace(
    /\b(?:import|export)\s+type\s[^;]*?\bfrom\s*['"][^'"]+['"]/g,
    ''
  )
  const patterns = [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  return patterns.flatMap((pattern) =>
    [...code.matchAll(pattern)].map((match) => match[1])
  )
}

/** The source file an import leads to, or null for a package or asset. */
function resolveImport(file: string, specifier: string): string | null {
  let base: string
  if (specifier.startsWith('.')) base = resolve(dirname(file), specifier)
  else if (specifier.startsWith('~icons/')) return null
  else if (specifier.startsWith('~test/'))
    base = join(repo, 'test', specifier.slice('~test/'.length))
  else if (specifier.startsWith('~')) base = join(src, specifier.slice(1))
  else return null
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
  ]) {
    if (
      /\.tsx?$/.test(candidate) &&
      existsSync(candidate) &&
      statSync(candidate).isFile()
    ) {
      return candidate
    }
  }
  return null
}

const isClientComponent = (file: string) =>
  /^\s*['"]use client['"]/.test(withoutComments(readFileSync(file, 'utf8')))

/** Every file reachable from `entries`, each with the chain that led there. */
function reachable(entries: readonly string[]): Map<string, string[]> {
  const seen = new Map<string, string[]>()
  const queue = entries.map((entry) => [entry])
  while (queue.length > 0) {
    const chain = queue.shift()!
    const file = chain.at(-1)!
    if (seen.has(file)) continue
    seen.set(file, chain)
    for (const specifier of importsOf(file)) {
      const target = resolveImport(file, specifier)
      if (target && !seen.has(target)) queue.push([...chain, target])
    }
  }
  return seen
}

const show = (file: string) => relative(repo, file).split(sep).join('/')

describe('the persona credentials', () => {
  it('are plainly not real', () => {
    expect(PERSONA_PASSWORD).toMatch(/^demo-/)
    for (const persona of PERSONAS) {
      expect(personaTotpSecret(persona)).toMatch(/^demo-authenticator-/)
    }
  })

  it('are kept apart from the persona data the browser may see', () => {
    const personas = readFileSync(
      join(src, 'domain', 'demo', 'personas.ts'),
      'utf8'
    )
    expect(personas).not.toContain(PERSONA_PASSWORD)
    expect(personas).not.toContain('demo-authenticator-')
  })

  it('carry the server-only marker, which fails a build that puts them in a client component', () => {
    expect(importsOf(CREDENTIALS)).toContain('server-only')
  })
})

describe('no client-side file can import the credentials', () => {
  const eslint = new ESLint({ cwd: repo })

  /** The rules ESLint breaks on `code`, as if it were in `file`. */
  const brokenRules = async (file: string, code: string) => {
    const [result] = await eslint.lintText(code, {
      filePath: join(repo, file),
    })
    return result.messages.map((message) => message.ruleId)
  }

  it.each([
    ['src/lib/probe.ts', '~server/demo/credentials'],
    ['src/lib/auth/probe.tsx', '~server/demo/credentials'],
    ['src/lib/auth/probe.tsx', '../../server/demo/credentials'],
    ['src/domain/demo/probe.ts', '~server/demo/credentials'],
    ['src/domain/demo/probe.ts', '../../server/demo/credentials'],
  ])(
    'ESLint refuses the import in %s from %s',
    async (file, specifier) => {
      const code = `import { PERSONA_PASSWORD } from '${specifier}'\nexport const leaked = PERSONA_PASSWORD\n`
      expect(await brokenRules(file, code)).toContain('no-restricted-imports')
    },
    60_000
  )

  it('ESLint lets the server import it', async () => {
    const code = `import { PERSONA_PASSWORD } from '~server/demo/credentials'\nexport const password = PERSONA_PASSWORD\n`
    expect(await brokenRules('src/server/demo/probe.ts', code)).not.toContain(
      'no-restricted-imports'
    )
  }, 60_000)

  it('finds the files that run in the browser, and follows their imports', () => {
    const clientComponents = sourceFiles(src).filter(isClientComponent)
    expect(clientComponents.map(show)).toEqual(
      expect.arrayContaining([
        'src/app/error.tsx',
        'src/components/app/ShellNav.tsx',
      ])
    )
    expect(clientComponents.length).toBeGreaterThan(20)

    // The walk itself: a route reaches the server through its imports
    const fromRoute = reachable([
      join(src, 'app', 'api', 'version', 'route.ts'),
    ])
    expect(fromRoute.has(join(src, 'server', 'demo', 'mode.ts'))).toBe(true)
    expect(fromRoute.has(join(src, 'server', 'env.ts'))).toBe(true)
    // And the seed reaches the credentials
    expect(
      reachable([join(src, 'server', 'db', 'seed.ts')]).has(CREDENTIALS)
    ).toBe(true)
  })

  it('no module that runs in the browser reaches src/server, the credentials included', () => {
    const entries = [
      ...sourceFiles(src).filter(isClientComponent),
      ...sourceFiles(join(src, 'lib')),
    ]
    const reached = reachable(entries)
    const serverSide = [...reached]
      .filter(([file]) => file.startsWith(join(src, 'server') + sep))
      .map(([, chain]) => chain.map(show).join(' -> '))
    expect(serverSide).toEqual([])
    expect(reached.has(CREDENTIALS)).toBe(false)
  })
})
