import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  BACKUP_CODE_BYTES,
  backupCodeFrom,
  readBackupCode,
} from './backup-codes'

const bytes = fc.uint8Array({
  minLength: BACKUP_CODE_BYTES,
  maxLength: BACKUP_CODE_BYTES,
})

describe('a backup code', () => {
  it('is ten symbols in two halves, without the ones that look alike', () => {
    fc.assert(
      fc.property(bytes, (random) => {
        expect(backupCodeFrom(random)).toMatch(
          /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/
        )
      })
    )
  })

  it('uses every symbol as often as any other', () => {
    const seen = new Map<string, number>()
    for (let byte = 0; byte < 256; byte += 1) {
      const code = backupCodeFrom(new Uint8Array(BACKUP_CODE_BYTES).fill(byte))
      seen.set(code[0], (seen.get(code[0]) ?? 0) + 1)
    }
    expect(seen.size).toBe(32)
    expect(new Set(seen.values())).toEqual(new Set([8]))
  })

  it('takes exactly the bytes it needs', () => {
    expect(() => backupCodeFrom(new Uint8Array(9))).toThrow(RangeError)
    expect(() => backupCodeFrom(new Uint8Array(11))).toThrow(RangeError)
  })
})

describe('what a person types', () => {
  it('is read as the code it was, however it is written', () => {
    fc.assert(
      fc.property(bytes, (random) => {
        const code = backupCodeFrom(random)
        for (const typed of [
          code,
          code.toLowerCase(),
          code.replace('-', ''),
          ` ${code.replace('-', ' ')} `,
          code.replace('-', '\u2013'),
          code.replaceAll('0', 'O').replaceAll('1', 'l'),
        ]) {
          expect(readBackupCode(typed)).toBe(code)
        }
      })
    )
  })

  it.each(['', '123456', 'ABCDE-ABCD', 'ABCDE-ABCDEF', 'ABCDE-ABCDU', '€'])(
    'is no code: %j',
    (typed) => {
      expect(readBackupCode(typed)).toBeNull()
    }
  )
})
