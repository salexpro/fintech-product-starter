import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const folder = fileURLToPath(new URL('./migrations', import.meta.url))
const files = readdirSync(folder)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => ({ name, text: readFileSync(join(folder, name), 'utf8') }))

const all = (text: string, what: RegExp) =>
  [...text.matchAll(what)].map(([, ...found]) => found)

describe('an index on a table that is there already', () => {
  // docs/deploy.md: build it by hand first, on a table of many millions. The
  // files up to 0050 ran everywhere before this rule
  const later = files.filter(({ name }) => name > '0051')

  it('is left out where somebody built it before', () => {
    const missing = later.flatMap(({ name, text }) => {
      const isNew = new Set(all(text, /CREATE TABLE "(\w+)"/g).flat())
      const isRemade = new Set(all(text, /DROP INDEX "(\w+)"/g).flat())
      return all(text, /CREATE (?:UNIQUE )?INDEX "(\w+)" ON "(\w+)"/g)
        .filter(([index, table]) => !isNew.has(table) && !isRemade.has(index))
        .map(([index]) => `${name}: ${index}`)
    })
    expect(missing).toEqual([])
    // The rule read something
    expect(
      later.flatMap(({ text }) => all(text, /INDEX IF NOT EXISTS "(\w+)"/g))
    ).not.toHaveLength(0)
  })
})
