import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { stepUpRoutes } from './step-up-routes.gen'

// The step-up guide lists the routes that ask for a code. It fell behind
// once, saying two routes did while five did; this keeps it in step.
const guide = readFileSync(
  new URL('../../../docs/step-up.md', import.meta.url),
  'utf8'
)

describe('the step-up guide', () => {
  const routes = Object.entries(stepUpRoutes).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, scope]) => ({
      route: `${method.toUpperCase()} ${path}`,
      scope,
    }))
  )

  it.each(routes)('lists $route with its scope', ({ route, scope }) => {
    const row = guide
      .split('\n')
      .find((line) => line.startsWith('|') && line.includes(`\`${route}\``))
    expect(row, route).toBeDefined()
    expect(row).toContain(`\`${scope}\``)
  })

  it('does not say the routes are fewer than they are', () => {
    expect(guide).not.toMatch(/Two routes use step-up/)
  })
})
