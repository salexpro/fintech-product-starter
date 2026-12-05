import { ESLint } from 'eslint'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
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
//      imports, read with the TypeScript parser.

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

/** A file's syntax tree, read the way the compiler reads it. */
const parse = (source: string) =>
  ts.createSourceFile(
    'source.tsx',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  )

/**
 * What a file loads when it runs: imports, re-exports, `import x =
 * require()`, `import()` and `require()`. Type-only imports and
 * re-exports are left out: the compiler removes them, so they load
 * nothing. An import whose names are each marked `type` is kept, since
 * the module may still be loaded for its side effects.
 */
function importsOfSource(source: string): string[] {
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const typeOnly =
        node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword
      if (!typeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
        found.push(node.moduleSpecifier.text)
      }
    } else if (ts.isExportDeclaration(node)) {
      if (
        !node.isTypeOnly &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        found.push(node.moduleSpecifier.text)
      }
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (
        !node.isTypeOnly &&
        ts.isExternalModuleReference(node.moduleReference) &&
        ts.isStringLiteral(node.moduleReference.expression)
      ) {
        found.push(node.moduleReference.expression.text)
      }
    } else if (ts.isCallExpression(node)) {
      const [argument] = node.arguments
      const loads =
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')
      if (loads && argument && ts.isStringLiteralLike(argument)) {
        found.push(argument.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(parse(source))
  return found
}

const importsOf = (file: string) => importsOfSource(readFileSync(file, 'utf8'))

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

/** Whether a file starts with the 'use client' directive. */
function isClientSource(source: string): boolean {
  for (const statement of parse(source).statements) {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isStringLiteral(statement.expression)
    ) {
      return false
    }
    if (statement.expression.text === 'use client') return true
  }
  return false
}

const isClientComponent = (file: string) =>
  isClientSource(readFileSync(file, 'utf8'))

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

describe('the import reader this file walks with', () => {
  it('reads an import that follows a type alias', () => {
    expect(
      importsOfSource(
        [
          "import type { Role } from './roles'",
          'export type Shape = { role: Role }',
          "import { leak } from './after-alias'",
          'type Local = Shape',
          "import { more } from './after-local-alias'",
          'export const shape: Local = { role: leak ?? more }',
        ].join('\n')
      )
    ).toEqual(['./after-alias', './after-local-alias'])
  })

  it('reads an import after a type-only import with no semicolons', () => {
    expect(
      importsOfSource(
        [
          "import type { A } from './types-only'",
          "export type { B } from './types-too'",
          "import { c } from './runs'",
        ].join('\n')
      )
    ).toEqual(['./runs'])
  })

  it('reads re-exports, a bare import, a dynamic import and a require', () => {
    expect(
      importsOfSource(
        [
          "import './side-effect'",
          "export { one } from './re-export'",
          "export * from './everything'",
          "export * as all from './namespace'",
          "const lazy = () => import('./lazy')",
          "const old = require('./required')",
          'export { lazy, old }',
        ].join('\n')
      ).sort()
    ).toEqual(
      [
        './everything',
        './lazy',
        './namespace',
        './re-export',
        './required',
        './side-effect',
      ].sort()
    )
  })

  it('counts an import whose names are all marked as types, which may still load the module', () => {
    expect(importsOfSource("import { type A } from './inline-type'")).toEqual([
      './inline-type',
    ])
  })

  it('is not fooled by comment markers inside strings', () => {
    expect(
      importsOfSource(
        [
          "const glob = 'src/*'",
          "import { hidden } from './between-markers'",
          "const end = '*/'",
          "const url = 'https://example.org/x'",
          "import { after } from './after-url'",
          'export { glob, hidden, end, url, after }',
        ].join('\n')
      )
    ).toEqual(['./between-markers', './after-url'])
  })

  it('skips imports written in comments', () => {
    expect(
      importsOfSource(
        [
          "// import { a } from './line-comment'",
          "/* import { b } from './block-comment' */",
          "import { c } from './real'",
        ].join('\n')
      )
    ).toEqual(['./real'])
  })

  it("finds 'use client' at the top, after comments, and nowhere else", () => {
    expect(isClientSource("'use client'\nexport const a = 1")).toBe(true)
    expect(isClientSource('// A note\n"use client"\nexport const a = 1')).toBe(
      true
    )
    expect(isClientSource("export const a = 'use client'")).toBe(false)
    expect(isClientSource("import a from './a'\n'use client'")).toBe(false)
  })
})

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

  it('appear in nothing generated for clients: the API document and the typed client', () => {
    const generated = [
      join(repo, 'openapi', 'openapi.json'),
      ...readdirSync(join(src, 'lib', 'api'))
        .filter((name) => name.endsWith('.gen.ts'))
        .map((name) => join(src, 'lib', 'api', name)),
    ]
    expect(generated.map(show)).toEqual(
      expect.arrayContaining([
        'openapi/openapi.json',
        'src/lib/api/schema.gen.ts',
        'src/lib/api/operations.gen.ts',
      ])
    )
    const secrets = [
      PERSONA_PASSWORD,
      ...PERSONAS.map((persona) => personaTotpSecret(persona)),
    ]
    for (const file of generated) {
      const text = readFileSync(file, 'utf8')
      for (const secret of secrets) {
        expect(text.includes(secret), `${show(file)} holds a credential`).toBe(
          false
        )
      }
    }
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
