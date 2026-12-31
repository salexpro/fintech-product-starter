import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'

import { landingFor } from './landing'
import { SEE, seenFrom } from './see'

describe('the moments the landing page leads to', () => {
  it('are places that the person it names can open', () => {
    for (const [key, seen] of Object.entries(SEE)) {
      if (seen.as === 'new_customer') continue
      const { roles } = PERSONAS.find((persona) => persona.key === seen.as)!
      expect(landingFor(roles, seen.to), key).toBe(seen.to)
      const [path] = seen.to.split('?')
      const area = path.startsWith('/ops') ? '(ops)' : '(customer)'
      const page = join(process.cwd(), 'src/app', area, path, 'page.tsx')
      expect(existsSync(page), page).toBe(true)
    }
  })

  it('are only those there are, whatever an address says', () => {
    expect(seenFrom('books')).toBe('books')
    for (const value of ['nothing', 'toString', '__proto__', ['books']]) {
      expect(seenFrom(value)).toBeNull()
    }
    expect(seenFrom(undefined)).toBeNull()
  })
})
