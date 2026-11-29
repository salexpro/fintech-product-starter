import { base32 } from '@better-auth/utils/base32'
import { describe, expect, it } from 'vitest'

import {
  decodeStoredSecret,
  matchTotp,
  totpCode,
  totpStep,
  TOTP_PERIOD_SECONDS,
} from './totp'

// The SHA-1 test secret and times from RFC 6238, appendix B. The RFC
// lists eight digits. The last six are the six-digit code.
const RFC_SECRET = '12345678901234567890'
const rfcVectors: [seconds: number, code: string][] = [
  [59, '287082'],
  [1_111_111_109, '081804'],
  [1_111_111_111, '050471'],
  [1_234_567_890, '005924'],
  [2_000_000_000, '279037'],
]

const atSeconds = (seconds: number) => new Date(seconds * 1000)

describe('totpCode', () => {
  it.each(rfcVectors)(
    'matches RFC 6238 at %i seconds',
    async (seconds, code) => {
      expect(await totpCode(RFC_SECRET, totpStep(atSeconds(seconds)))).toBe(
        code
      )
    }
  )
})

describe('matchTotp', () => {
  it('returns the time step of the code', async () => {
    expect(await matchTotp(RFC_SECRET, '287082', atSeconds(59))).toBe(1)
  })

  it('accepts the step before and the step after, and names it', async () => {
    const step = totpStep(atSeconds(1_234_567_890))
    const code = await totpCode(RFC_SECRET, step)
    for (const drift of [-1, 0, 1]) {
      const now = atSeconds(1_234_567_890 + drift * TOTP_PERIOD_SECONDS)
      expect(await matchTotp(RFC_SECRET, code, now)).toBe(step)
    }
  })

  it('refuses a code from two steps away', async () => {
    const code = await totpCode(RFC_SECRET, totpStep(atSeconds(1_234_567_890)))
    for (const drift of [-2, 2]) {
      const now = atSeconds(1_234_567_890 + drift * TOTP_PERIOD_SECONDS)
      expect(await matchTotp(RFC_SECRET, code, now)).toBeNull()
    }
  })

  it('refuses a wrong code and a code for another secret', async () => {
    const now = atSeconds(59)
    expect(await matchTotp(RFC_SECRET, '287083', now)).toBeNull()
    expect(await matchTotp('another-secret', '287082', now)).toBeNull()
  })

  it.each([
    '',
    '28708',
    '2870820',
    '28708a',
    ' 287082',
    '287 082',
    '２８７０８２',
  ])('refuses %j, which is not six digits', async (code) => {
    expect(await matchTotp(RFC_SECRET, code, atSeconds(59))).toBeNull()
  })
})

describe('decodeStoredSecret', () => {
  it('uses a generated secret as it is', () => {
    expect(decodeStoredSecret(RFC_SECRET)).toBe(RFC_SECRET)
  })

  it('decodes an imported base32 secret to the same bytes', async () => {
    const encoded = base32.encode(RFC_SECRET, { padding: false })
    const decoded = decodeStoredSecret(`base32:${encoded.toLowerCase()}`)
    expect(decoded).toBeInstanceOf(Uint8Array)
    expect(await matchTotp(decoded, '287082', atSeconds(59))).toBe(1)
  })
})
