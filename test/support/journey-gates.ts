import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

import * as allContracts from '~server/http/contracts'
import type { RouteContract } from '~server/http/contract'

/**
 * Which routes ask, in demo mode, that the caller's browser holds the
 * journey of the record they act on, read from the code and not from a
 * list.
 *
 * The rule is needsSameTour in src/domain/ops/gate.ts. A gate is a
 * function under src/domain that calls it. A route asks it when its
 * handler reaches a gate through the functions it calls, followed
 * across imports. Only writes count: a read runs the gate too, to show
 * whether an action is open, but never refuses.
 *
 * The parse is by syntax only. A name is followed when it is a top
 * level function or constant of a file under src, or an import of one.
 */

const src = fileURLToPath(new URL('../../src/', import.meta.url))

const RULE = { file: join(src, 'domain/ops/gate.ts'), name: 'needsSameTour' }

interface Declaration {
  file: string
  name: string
}

interface ParsedFile {
  /** Top level functions, constants and classes, by name. */
  declarations: Map<string, ts.Node>
  /** Imported names, and where they come from. `*` is a namespace. */
  imports: Map<string, Declaration>
  /** Names exported from another file, or under another name. */
  reexports: Map<string, Declaration>
  /** The files of `export * from`. */
  starExports: string[]
}

const keyOf = ({ file, name }: Declaration) => `${file}#${name}`

/** The file a specifier names, when it is one of src. */
function resolveModule(from: string, specifier: string): string | null {
  let base: string
  if (/^~(icons|test)\//.test(specifier)) return null
  if (specifier.startsWith('~')) base = join(src, specifier.slice(1))
  else if (specifier.startsWith('.')) base = resolve(dirname(from), specifier)
  else return null
  const candidates = [
    `${base}.ts`,
    `${base}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

const parsed = new Map<string, ParsedFile>()

function parse(file: string): ParsedFile {
  const cached = parsed.get(file)
  if (cached) return cached
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  const result: ParsedFile = {
    declarations: new Map(),
    imports: new Map(),
    reexports: new Map(),
    starExports: [],
  }
  const moduleOf = (specifier: ts.Expression | undefined) =>
    specifier && ts.isStringLiteral(specifier)
      ? resolveModule(file, specifier.text)
      : null

  for (const statement of source.statements) {
    if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement)) &&
      statement.name
    ) {
      result.declarations.set(statement.name.text, statement)
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          result.declarations.set(declaration.name.text, declaration)
        }
      }
    } else if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause
      const from = moduleOf(statement.moduleSpecifier)
      if (!clause || clause.isTypeOnly || !from) continue
      if (clause.name) {
        result.imports.set(clause.name.text, { file: from, name: 'default' })
      }
      const bindings = clause.namedBindings
      if (bindings && ts.isNamespaceImport(bindings)) {
        result.imports.set(bindings.name.text, { file: from, name: '*' })
      } else if (bindings) {
        for (const element of bindings.elements) {
          if (element.isTypeOnly) continue
          const name = (element.propertyName ?? element.name).text
          result.imports.set(element.name.text, { file: from, name })
        }
      }
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      const from = moduleOf(statement.moduleSpecifier)
      const clause = statement.exportClause
      if (!clause) {
        if (from) result.starExports.push(from)
      } else if (ts.isNamedExports(clause)) {
        for (const element of clause.elements) {
          const name = (element.propertyName ?? element.name).text
          result.reexports.set(element.name.text, { file: from ?? file, name })
        }
      }
    }
  }
  parsed.set(file, result)
  return result
}

const resolved = new Map<string, Declaration | null>()

/** Where a name, seen in a file or asked of it, is declared. */
function declarationOf(
  file: string,
  name: string,
  seen = new Set<string>()
): Declaration | null {
  const key = keyOf({ file, name })
  if (resolved.has(key)) return resolved.get(key)!
  if (seen.has(key)) return null
  seen.add(key)
  const own = parse(file)
  let found: Declaration | null = null
  if (own.declarations.has(name)) found = { file, name }
  else {
    const via = own.imports.get(name) ?? own.reexports.get(name)
    if (via && via.name !== '*') found = declarationOf(via.file, via.name, seen)
    for (const star of own.starExports) {
      found ??= declarationOf(star, name, seen)
    }
  }
  resolved.set(key, found)
  return found
}

/** The declarations a piece of a file refers to. */
function referencesIn(file: string, node: ts.Node): Declaration[] {
  const own = parse(file)
  const found = new Map<string, Declaration>()
  const add = (declaration: Declaration | null) => {
    if (declaration) found.set(keyOf(declaration), declaration)
  }
  const visit = (current: ts.Node) => {
    if (ts.isTypeNode(current)) return
    if (
      ts.isPropertyAccessExpression(current) &&
      ts.isIdentifier(current.expression)
    ) {
      const namespace = own.imports.get(current.expression.text)
      if (namespace?.name === '*') {
        add(declarationOf(namespace.file, current.name.text))
      }
    }
    const { parent } = current
    const isMemberName =
      (ts.isPropertyAccessExpression(parent) && parent.name === current) ||
      (ts.isPropertyAssignment(parent) && parent.name === current)
    if (ts.isIdentifier(current) && !isMemberName) {
      add(declarationOf(file, current.text))
    }
    ts.forEachChild(current, visit)
  }
  visit(node)
  return [...found.values()]
}

const edges = new Map<string, Declaration[]>()

function referencesOf(declaration: Declaration): Declaration[] {
  const key = keyOf(declaration)
  let found = edges.get(key)
  if (!found) {
    const node = parse(declaration.file).declarations.get(declaration.name)!
    found = referencesIn(declaration.file, node)
    edges.set(key, found)
  }
  return found
}

/** Every declaration reachable from a piece of a file, by key. */
function reachableFrom(file: string, node: ts.Node): Set<string> {
  const seen = new Set<string>()
  const queue = referencesIn(file, node)
  while (queue.length > 0) {
    const next = queue.pop()!
    const key = keyOf(next)
    if (seen.has(key)) continue
    seen.add(key)
    queue.push(...referencesOf(next))
  }
  return seen
}

function filesUnder(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return filesUnder(path, keep)
    return keep(entry.name) ? [path] : []
  })
}

/** A path from src, with forward slashes, for messages. */
const fromSrc = (file: string) => relative(src, file).split(sep).join('/')

const contractsByName = allContracts as unknown as Record<string, unknown>

/** Each `defineRoute(contract)(handler)` of a route file. */
function routesOf(file: string) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  const found: { contract: RouteContract; handler: ts.Node }[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isCallExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'defineRoute'
    ) {
      const [argument] = node.expression.arguments
      const [handler] = node.arguments
      const contract =
        argument && ts.isIdentifier(argument)
          ? (contractsByName[argument.text] as RouteContract | undefined)
          : undefined
      if (!contract || !handler) {
        throw new Error(`${fromSrc(file)}: a defineRoute this cannot read`)
      }
      found.push({ contract, handler })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

export interface JourneyGates {
  /** Each gate that asks the rule, as `path#name`, and the writes that reach it. */
  gates: Map<string, string[]>
  /** The operationIds of every write that reaches a gate, sorted. */
  operations: string[]
}

let scanned: JourneyGates | null = null

export function scanJourneyGates(): JourneyGates {
  if (scanned) return scanned
  const rule = keyOf(RULE)
  const gates = new Map<string, string[]>()
  for (const file of filesUnder(join(src, 'domain'), (name) =>
    /^(?!.*\.test\.ts$).*\.ts$/.test(name)
  )) {
    for (const name of parse(file).declarations.keys()) {
      const gate = { file, name }
      // The rule names itself in its own declaration
      if (keyOf(gate) === rule) continue
      if (referencesOf(gate).some((target) => keyOf(target) === rule)) {
        gates.set(keyOf(gate), [])
      }
    }
  }

  const operations = new Set<string>()
  for (const file of filesUnder(join(src, 'app/api'), (name) =>
    /^route\.tsx?$/.test(name)
  )) {
    for (const { contract, handler } of routesOf(file)) {
      if (contract.method === 'GET') continue
      const reached = reachableFrom(file, handler)
      for (const [gate, routes] of gates) {
        if (!reached.has(gate)) continue
        routes.push(contract.operationId)
        operations.add(contract.operationId)
      }
    }
  }

  scanned = {
    gates: new Map(
      [...gates].map(([key, routes]) => [
        `${fromSrc(key.split('#')[0])}#${key.split('#')[1]}`,
        routes.sort(),
      ])
    ),
    operations: [...operations].sort(),
  }
  return scanned
}
