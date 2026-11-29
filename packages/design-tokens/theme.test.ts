import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const theme = readFileSync(new URL('./theme.css', import.meta.url), 'utf8')

/** The declarations inside the first {...} block after a selector. */
function declarationsAfter(selector: string) {
  const start = theme.indexOf(selector)
  expect(start, `${selector} not found`).toBeGreaterThanOrEqual(0)
  const open = theme.indexOf('{', start + selector.length)
  const close = theme.indexOf('}', open)
  return theme
    .slice(open + 1, close)
    .replace(/\s+/g, ' ')
    .replace(/\(\s/g, '(')
    .replace(/\s\)/g, ')')
    .split(';')
    .map((line) => line.trim())
    .filter(Boolean)
}

describe('theme.css', () => {
  it('keeps the system and forced dark themes identical', () => {
    const system = declarationsAfter(":root:not([data-theme='light'])")
    const forced = declarationsAfter("\n[data-theme='dark']")
    expect(system.length).toBeGreaterThan(20)
    expect(forced).toEqual(system)
  })

  it('gives every light semantic colour a dark value', () => {
    const dark = new Set(
      declarationsAfter("\n[data-theme='dark']").map(
        (line) => line.split(':')[0]
      )
    )
    const semanticStart = theme.indexOf('/* 2. Semantic tokens')
    const semanticEnd = theme.indexOf(':root,', semanticStart)
    const light = [
      ...theme
        .slice(semanticStart, semanticEnd)
        .matchAll(/(--color-[a-z0-9-]+):/g),
    ].map((match) => match[1])

    expect(light.length).toBeGreaterThan(20)
    expect(light.filter((name) => !dark.has(name))).toEqual([])
  })
})
