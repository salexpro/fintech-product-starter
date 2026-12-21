import { describe, expect, it } from 'vitest'

import { checkPersonName, PARTY_NAME_MAX, withoutNames } from './names'

describe('checkPersonName', () => {
  it.each([
    ['  Nadia   Ferro ', 'Nadia Ferro'],
    ["Aoife O'Neill", "Aoife O'Neill"],
    ['Li Na', 'Li Na'],
    ['Dr Lena Quist', 'Dr Lena Quist'],
    ['吴信利', '吴信利'],
    ['Zoë Åström-Núñez', 'Zoë Åström-Núñez'],
  ])('takes %s', (text, name) => {
    expect(checkPersonName(text)).toEqual({ ok: true, name })
  })

  it.each([
    '',
    '   ',
    'x',
    'xxxxx',
    'xx xx',
    'ABCDEFG',
    'Dr',
    'Mr. Mrs.',
    'An Other',
    'My Customer',
    'unknown',
    'N.A.',
    'Myself',
    'Nadia 2',
    '<b>Nadia</b>',
    'N'.repeat(PARTY_NAME_MAX + 1),
  ])('refuses "%s", and never repeats it', (text) => {
    const check = checkPersonName(text)
    expect(check.ok).toBe(false)
    if (!check.ok && text.trim().length > 2) {
      expect(check.message).not.toContain(text.trim())
    }
  })
})

describe('withoutNames', () => {
  it('takes a name and its parts out of nested text, whatever the case', () => {
    expect(
      withoutNames(
        {
          message: 'No match for NADIA FERRO (ferro, nadia)',
          hits: [{ who: 'Ferro', score: 3 }],
          none: null,
        },
        ['Nadia Ferro']
      )
    ).toEqual({
      message: 'No match for [name] ([name], [name])',
      hits: [{ who: '[name]', score: 3 }],
      none: null,
    })
  })

  it('leaves words that only contain a part of it, and everything with no names', () => {
    expect(withoutNames('Ferroconcrete', ['Nadia Ferro'])).toBe('Ferroconcrete')
    expect(withoutNames('Nadia', [])).toBe('Nadia')
    expect(withoutNames('a.b', ['a.b (c)'])).toBe('a.b')
  })
})
