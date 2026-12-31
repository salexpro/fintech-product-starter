import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// A second guard for the layer boundaries, next to the ESLint rules in
// eslint.config.mjs. It reads every source file and checks what it
// imports, so the rule holds even for a file ESLint was told to skip.

const src = fileURLToPath(new URL('.', import.meta.url))

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
      ? [path]
      : []
  })
}

/** Every module a file imports, re-exports, requires or loads lazily. */
function importsOf(file: string): string[] {
  const code = readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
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

/** Where an import leads: a folder under src, or a package name. */
function targetOf(file: string, specifier: string): string {
  if (specifier.startsWith('.')) {
    const target = relative(src, resolve(dirname(file), specifier))
    return target.startsWith('..') ? 'outside src' : `src/${target}`
  }
  if (specifier.startsWith('~')) return `src/${specifier.slice(1)}`
  return specifier
}

const violations = (
  layer: string,
  allowed: (target: string) => boolean
): string[] =>
  sourceFiles(join(src, layer)).flatMap((file) =>
    importsOf(file)
      .map((specifier) => targetOf(file, specifier))
      .filter((target) => !allowed(target))
      .map((target) => `${relative(src, file)} imports ${target}`)
  )

describe('layer boundaries', () => {
  it('finds the source files and their imports', () => {
    const files = sourceFiles(join(src, 'domain')).map((file) =>
      relative(src, file)
    )
    expect(files).toContain('domain/ledger/journal.ts')
    expect(files.length).toBeGreaterThan(20)
    expect(
      importsOf(join(src, 'domain/ledger/journal.ts')).map((specifier) =>
        targetOf(join(src, 'domain/ledger/journal.ts'), specifier)
      )
    ).toContain('src/domain/shared/sha256')
  })

  it('src/domain imports only itself, zod and the hash of a chain address', () => {
    expect(
      violations(
        'domain',
        (target) =>
          target.startsWith('src/domain/') ||
          target === 'zod' ||
          target.startsWith('zod/') ||
          target.startsWith('@noble/hashes/')
      )
    ).toEqual([])
  })

  it('src/lib does not import server code or the database', () => {
    const banned = ['server-only', 'drizzle-orm', 'drizzle-kit', 'pg']
    expect(
      violations(
        'lib',
        (target) =>
          !target.startsWith('src/server') &&
          target !== 'outside src' &&
          !target.startsWith('node:') &&
          !banned.some(
            (name) => target === name || target.startsWith(`${name}/`)
          )
      )
    ).toEqual([])
  })

  it('only the auth adapter and its browser client import Better Auth', () => {
    const allowed = (file: string) =>
      file.startsWith(join('server', 'auth') + sep) ||
      file === join('lib', 'auth', 'better-auth-client.ts')
    const importers = sourceFiles(src)
      .filter((file) =>
        importsOf(file).some((specifier) =>
          /^(@better-auth\/|better-auth(\/|$))/.test(specifier)
        )
      )
      .map((file) => relative(src, file))
    expect(importers.length).toBeGreaterThan(0)
    expect(importers.filter((file) => !allowed(file))).toEqual([])
  })

  it('every module in src/server that the app can import is server-only', () => {
    // Schema files are loaded by drizzle-kit outside the app, so they
    // stay free of the marker. Everything else must carry it.
    const unmarked = sourceFiles(join(src, 'server'))
      .filter((file) => !file.includes(`${join('server', 'db', 'schema')}`))
      .filter((file) => !importsOf(file).includes('server-only'))
      .map((file) => relative(src, file))
    expect(unmarked).toEqual([])
  })
})
