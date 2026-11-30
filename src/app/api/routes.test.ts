import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { operations } from '~lib/api/operations.gen'
import { stepUpRoutes } from '~lib/api/step-up-routes.gen'
import { HTTP_METHODS, type RouteContract } from '~server/http/contract'
import { contracts } from '~server/http/contracts'
import { contractOf } from '~server/http/define-route'

// No route without a contract, and no contract without a route. This
// test walks the route files, so a handler that skips defineRoute, or a
// contract that points at the wrong path, fails here.

const apiDir = fileURLToPath(new URL('.', import.meta.url))
const srcDir = join(apiDir, '..', '..')

/**
 * The route files that are not built with defineRoute, and why. Nothing
 * under v1 or ops/v1 may be listed here.
 */
const EXEMPT: Record<string, string> = {
  'auth/[...all]/route.ts':
    'Better Auth serves these endpoints and owns their contract',
  'csp-report/route.ts': 'Takes violation reports from browsers, not JSON',
}

/** Exports Next.js reads from a route file besides the handlers. */
const SEGMENT_CONFIG = new Set([
  'dynamic',
  'dynamicParams',
  'revalidate',
  'fetchCache',
  'runtime',
  'preferredRegion',
  'maxDuration',
])

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return routeFiles(path)
    return /^route\.tsx?$/.test(entry.name) ? [path] : []
  })
}

const files = routeFiles(apiDir).map((file) =>
  relative(apiDir, file).split(sep).join('/')
)
const defined = files.filter((file) => !(file in EXEMPT))

/** src/app/api/v1/users/[userId]/route.ts serves /api/v1/users/{userId}. */
function pathOf(file: string): string {
  const segments = file.split('/').slice(0, -1)
  return ['/api', ...segments].join('/').replace(/\[([A-Za-z0-9]+)\]/g, '{$1}')
}

async function handlersOf(file: string) {
  const loaded = (await import(join(apiDir, file))) as Record<string, unknown>
  return Object.entries(loaded)
}

describe('route files', () => {
  it('are found', () => {
    expect(defined).toContain('v1/me/route.ts')
    // One file per path. A file can hold several methods, such as a GET
    // that lists and a POST that creates
    expect(defined.length).toBeGreaterThanOrEqual(
      new Set(contracts.map((contract) => contract.path)).size
    )
  })

  it('exempts only files that exist, and none under v1 or ops/v1', () => {
    for (const file of Object.keys(EXEMPT)) {
      expect(existsSync(join(apiDir, file)), file).toBe(true)
      expect(file).not.toMatch(/^(v1|ops\/v1)\//)
    }
  })

  it.each(defined)(
    '%s: every handler is built by defineRoute, for its own method and path',
    async (file) => {
      const exports = await handlersOf(file)
      const handlers = exports.filter(([name]) => !SEGMENT_CONFIG.has(name))
      expect(handlers.length).toBeGreaterThan(0)

      for (const [name, handler] of handlers) {
        expect(HTTP_METHODS, `${file} exports ${name}`).toContain(name)
        const contract = contractOf(handler)
        expect(
          contract,
          `${file} ${name} is not built by defineRoute`
        ).not.toBeNull()
        expect(contract!.method).toBe(name)
        expect(contract!.path).toBe(pathOf(file))
      }
    }
  )

  it('cover every contract, and nothing else', async () => {
    const served: RouteContract[] = []
    for (const file of defined) {
      for (const [, handler] of await handlersOf(file)) {
        const contract = contractOf(handler)
        if (contract) served.push(contract)
      }
    }
    // The same objects, not just the same names
    expect(new Set(served)).toEqual(new Set(contracts))
    expect(served).toHaveLength(contracts.length)
  })
})

describe('the generated client files', () => {
  it('list every operation with the settings of its contract', () => {
    expect(operations).toEqual(
      Object.fromEntries(
        contracts.map((contract) => [
          contract.operationId,
          {
            method: contract.method,
            path: contract.path,
            auth: contract.auth,
            permission: contract.permission,
            stepUp: contract.stepUp,
            idempotent: contract.idempotent,
          },
        ])
      )
    )
  })

  it('list exactly the routes whose contract asks for step-up', () => {
    const fromContracts: Record<string, Record<string, string>> = {}
    for (const contract of contracts) {
      if (!contract.stepUp) continue
      fromContracts[contract.path] = {
        ...fromContracts[contract.path],
        [contract.method.toLowerCase()]: contract.stepUp,
      }
    }
    expect(stepUpRoutes).toEqual(fromContracts)
    expect(Object.keys(stepUpRoutes).length).toBeGreaterThan(0)
  })

  it('agree with the OpenAPI document', () => {
    const document = JSON.parse(
      readFileSync(join(srcDir, '..', 'openapi', 'openapi.json'), 'utf8')
    ) as {
      paths: Record<string, Record<string, Record<string, unknown>>>
    }
    for (const contract of contracts) {
      const operation =
        document.paths[contract.path]?.[contract.method.toLowerCase()]
      expect(operation, contract.operationId).toBeDefined()
      expect(operation.operationId).toBe(contract.operationId)
      expect(operation['x-step-up'] ?? null).toBe(contract.stepUp)
      expect(operation['x-permission'] ?? null).toBe(contract.permission)
      expect(operation['x-idempotent'] ?? false).toBe(contract.idempotent)
    }
    const documented = Object.values(document.paths).flatMap((methods) =>
      Object.keys(methods)
    )
    expect(documented).toHaveLength(contracts.length)
  })
})

describe('the step-up guard in the source', () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return sourceFiles(path)
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)
        ? [path]
        : []
    })
  }

  const using = (pattern: RegExp) =>
    sourceFiles(srcDir)
      .filter((file) => pattern.test(readFileSync(file, 'utf8')))
      .map((file) => relative(srcDir, file).split(sep).join('/'))
      .sort()

  it('is applied in one place: defineRoute', () => {
    // Its definition, and the one caller. A route that guarded itself
    // by hand would show up here.
    expect(using(/\brequireStepUp\(/)).toEqual([
      'server/auth/step-up-guard.ts',
      'server/http/define-route.ts',
    ])
  })

  it('is the only code that spends a grant', () => {
    expect(using(/\bredeemGrant\(/)).toEqual([
      'server/auth/step-up-grants.ts',
      'server/auth/step-up-guard.ts',
    ])
  })
})
