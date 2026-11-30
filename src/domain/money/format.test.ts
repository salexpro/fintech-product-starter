import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ASSET_CODES } from './assets'
import { formatMoney, MINUS_SIGN } from './format'

describe('formatMoney', () => {
  it('writes dollars with a symbol, grouping and two decimals', () => {
    expect(formatMoney(44000n, 'USD')).toBe('$440.00')
    expect(formatMoney(41873487n, 'USD')).toBe('$418,734.87')
    expect(formatMoney(100000000n, 'USD')).toBe('$1,000,000.00')
    expect(formatMoney(5n, 'USD')).toBe('$0.05')
  })

  it('marks a loss with a true minus sign before the symbol', () => {
    expect(formatMoney(-17350n, 'USD')).toBe('−$173.50')
    expect(MINUS_SIGN).toBe('−')
    expect(formatMoney(-17350n, 'USD')).not.toContain('-')
  })

  it('leaves gains unsigned unless asked', () => {
    expect(formatMoney(17350n, 'USD')).toBe('$173.50')
    expect(formatMoney(17350n, 'USD', { sign: 'always' })).toBe('+$173.50')
    expect(formatMoney(-17350n, 'USD', { sign: 'never' })).toBe('$173.50')
  })

  it('never signs a zero', () => {
    expect(formatMoney(0n, 'USD')).toBe('$0.00')
    expect(formatMoney(0n, 'USD', { sign: 'always' })).toBe('$0.00')
  })

  it('never signs a value that rounds to zero', () => {
    // A tenth of a cent in ACUSD, shown with two decimals
    expect(formatMoney(-1000n, 'ACUSD', { maxDecimals: 2 })).toBe('0.00 ACUSD')
    expect(formatMoney(-4n, 'USD', { compact: true })).toBe('$0')
  })

  it('writes the code after assets that have no symbol', () => {
    expect(formatMoney(1_500_000n, 'ACUSD')).toBe('1.50 ACUSD')
    expect(formatMoney(1_234_567n, 'ACUSD')).toBe('1.234567 ACUSD')
    expect(formatMoney(-480_000_000n, 'ACUSD')).toBe('−480.00 ACUSD')
    expect(formatMoney(2_500_000n, 'ACME')).toBe('2.5 ACME')
    expect(formatMoney(3_000_000n, 'ACME')).toBe('3 ACME')
  })

  it('rounds half up when it shows fewer decimals', () => {
    expect(formatMoney(1_005_000n, 'ACUSD', { maxDecimals: 2 })).toBe(
      '1.01 ACUSD'
    )
    expect(formatMoney(1_004_999n, 'ACUSD', { maxDecimals: 2 })).toBe(
      '1.00 ACUSD'
    )
    expect(formatMoney(12345n, 'USD', { maxDecimals: 0 })).toBe('$123')
  })

  it('keeps every digit of a value past the float range', () => {
    expect(formatMoney(123456789012345678901234567n, 'USD')).toBe(
      '$1,234,567,890,123,456,789,012,345.67'
    )
  })

  it('has a compact form', () => {
    expect(formatMoney(48700n, 'USD', { compact: true })).toBe('$487')
    expect(formatMoney(2234463n, 'USD', { compact: true })).toBe('$22.3K')
    expect(formatMoney(-4394548n, 'USD', { compact: true })).toBe('−$43.9K')
    expect(formatMoney(120000000n, 'USD', { compact: true })).toBe('$1.2M')
    expect(formatMoney(2_500_000_000_000n, 'ACUSD', { compact: true })).toBe(
      '2.5M ACUSD'
    )
  })

  it('rounds the compact form once, from the exact amount', () => {
    const compact = { compact: true }
    // 22,349.99 is 22.3K. Rounding to 22,350 first gave 22.4K
    expect(formatMoney(2234999n, 'USD', compact)).toBe('$22.3K')
    expect(formatMoney(2235000n, 'USD', compact)).toBe('$22.4K')
    // 999,949.50 is 999.9K. Rounding to 999,950 first gave 1M
    expect(formatMoney(99994950n, 'USD', compact)).toBe('$999.9K')
    expect(formatMoney(-99994950n, 'USD', compact)).toBe('−$999.9K')
    expect(formatMoney(99995000n, 'USD', compact)).toBe('$1M')
    expect(formatMoney(999_949_500_000n, 'ACUSD', compact)).toBe('999.9K ACUSD')
    // As a float this is 5,123,456.75T, which rounds up
    expect(formatMoney(512345674999999999900n, 'USD', compact)).toBe(
      '$5,123,456.7T'
    )
  })

  it('shows whole units where the locale does not shorten', () => {
    const compact = { compact: true }
    expect(formatMoney(48750n, 'USD', compact)).toBe('$488')
    expect(formatMoney(99949n, 'USD', compact)).toBe('$999')
    expect(formatMoney(99950n, 'USD', compact)).toBe('$1K')
    expect(formatMoney(49n, 'USD', compact)).toBe('$0')
    expect(formatMoney(-50n, 'USD', compact)).toBe('−$1')
    expect(formatMoney(0n, 'ACUSD', compact)).toBe('0 ACUSD')
    // German shortens from a million
    expect(formatMoney(2234463n, 'USD', { ...compact, locale: 'de-DE' })).toBe(
      '$22.345'
    )
    expect(
      formatMoney(120000000n, 'USD', { ...compact, locale: 'de-DE' })
    ).toBe('$1,2\u00a0Mio.')
  })

  it('follows the locale for grouping and the decimal mark', () => {
    expect(formatMoney(123456n, 'USD', { locale: 'de-DE' })).toBe('$1.234,56')
  })

  it('writes the whole amount in the locale digits', () => {
    const arabic = { locale: 'ar-EG' }
    expect(formatMoney(123456n, 'USD', arabic)).toBe('$١٬٢٣٤٫٥٦')
    expect(formatMoney(2234999n, 'USD', { ...arabic, compact: true })).toBe(
      '$٢٢٫٣\u00a0ألف'
    )
    expect(formatMoney(1_234_567n, 'ACUSD', arabic)).toBe('١٫٢٣٤٥٦٧ ACUSD')
    expect(formatMoney(1_500_000n, 'ACUSD', arabic)).toBe('١٫٥٠ ACUSD')
    expect(formatMoney(-17350n, 'USD', arabic)).toBe('−$١٧٣٫٥٠')
    expect(formatMoney(0n, 'USD', arabic)).toBe('$٠٫٠٠')
    expect(formatMoney(-1000n, 'ACUSD', { ...arabic, maxDecimals: 2 })).toBe(
      '٠٫٠٠ ACUSD'
    )
    expect(formatMoney(123456789012345678901234567n, 'USD', arabic)).toBe(
      '$١٬٢٣٤٬٥٦٧٬٨٩٠٬١٢٣٬٤٥٦٬٧٨٩٬٠١٢٬٣٤٥٫٦٧'
    )
  })

  it('writes digits of one numeral system only', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 24n), max: 10n ** 24n }),
        fc.constantFrom(...ASSET_CODES),
        fc.boolean(),
        (amount, asset, compact) => {
          const latin = formatMoney(amount, asset, { compact })
          const arabic = formatMoney(amount, asset, {
            compact,
            locale: 'ar-EG',
          })
          expect(latin).not.toMatch(/[٠-٩]/)
          expect(arabic).not.toMatch(/[0-9]/)
        }
      )
    )
  })

  it('accepts an asset definition', () => {
    const points = {
      code: 'PTS',
      kind: 'fiat',
      name: 'Points',
      scale: 0,
      display: { minDecimals: 0, maxDecimals: 0 },
    } as const
    expect(formatMoney(1200n, points)).toBe('1,200 PTS')
  })

  it('never prints a hyphen minus or a signed zero', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 24n), max: 10n ** 24n }),
        fc.constantFrom(...ASSET_CODES),
        fc.boolean(),
        fc.constantFrom('negative', 'always', 'never') as fc.Arbitrary<
          'negative' | 'always' | 'never'
        >,
        (amount, asset, compact, sign) => {
          const text = formatMoney(amount, asset, { compact, sign })
          expect(text).not.toContain('-')
          const digits = text.replace(/[^0-9]/g, '')
          if (/^0*$/.test(digits)) {
            expect(text).not.toMatch(/[+−]/)
          }
          if (amount < 0n && sign !== 'never' && !/^0*$/.test(digits)) {
            expect(text.startsWith('−')).toBe(true)
          }
        }
      )
    )
  })

  it('shows exactly the digits of the decimal string', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 24n }), (amount) => {
        const shown = formatMoney(amount, 'USD').replace(/[$,]/g, '')
        const digits = amount.toString().padStart(3, '0')
        expect(shown).toBe(`${digits.slice(0, -2)}.${digits.slice(-2)}`)
      })
    )
  })
})

describe('formatMoney on an engine that reads decimal strings as floats', () => {
  // Intl before Intl.NumberFormat v3 turned a numeric string into a float
  function floatingIntl() {
    type Input = number | bigint | Intl.StringNumericLiteral
    const read = (value: Input) =>
      typeof value === 'string' ? Number(value) : value
    class FloatingNumberFormat extends Intl.NumberFormat {
      format(value: Input) {
        return super.format(read(value))
      }
      formatToParts(value?: Input) {
        return super.formatToParts(value === undefined ? value : read(value))
      }
    }
    return Object.create(Intl, {
      NumberFormat: { value: FloatingNumberFormat },
    })
  }

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('this engine reads them exactly', () => {
    expect(new Intl.NumberFormat('en-US').format('9007199254740993')).toBe(
      '9,007,199,254,740,993'
    )
  })

  it('keeps the bigint path and every digit', async () => {
    vi.stubGlobal('Intl', floatingIntl())
    vi.resetModules()
    const { formatMoney: format } = await import('./format')
    expect(format(123456789012345678901234567n, 'USD')).toBe(
      '$1,234,567,890,123,456,789,012,345.67'
    )
    expect(format(1_234_567n, 'ACUSD')).toBe('1.234567 ACUSD')
    expect(format(-17350n, 'USD')).toBe('−$173.50')
    expect(format(0n, 'USD', { sign: 'always' })).toBe('$0.00')
    expect(format(123456n, 'USD', { locale: 'de-DE' })).toBe('$1.234,56')
    expect(format(2234463n, 'USD', { compact: true })).toBe('$22.3K')
    expect(format(512345674999999999900n, 'USD', { compact: true })).toBe(
      '$5,123,456.7T'
    )
    expect(format(-4n, 'USD', { compact: true })).toBe('$0')
  })

  it('rounds the compact form once with bigints only', async () => {
    vi.stubGlobal('Intl', floatingIntl())
    vi.resetModules()
    const { formatMoney: format } = await import('./format')
    const compact = { compact: true }
    // Rounding to whole units first gave $22.4K, $1.1K and $1M
    expect(format(2234999n, 'USD', compact)).toBe('$22.3K')
    expect(format(104950n, 'USD', compact)).toBe('$1K')
    expect(format(99994950n, 'USD', compact)).toBe('$999.9K')
    expect(format(99950n, 'USD', compact)).toBe('$1K')
    // German shortens from a million, Japanese from ten thousand
    expect(format(99999950n, 'USD', { ...compact, locale: 'de-DE' })).toBe(
      '$1\u00a0Mio.'
    )
    expect(format(999950n, 'USD', { ...compact, locale: 'ja-JP' })).toBe('$1万')
  })

  it('shows in the compact form what the exact path shows', async () => {
    const locales = ['en-US', 'de-DE', 'ja-JP', 'hi-IN', 'ar-EG']
    // Whole units next to a tie of a short unit, where rounding twice
    // would show, or anywhere, then the minor units
    const whole = fc.oneof(
      fc
        .tuple(
          fc.integer({ min: 3, max: 17 }),
          fc.bigInt({ min: 1n, max: 9999n }),
          fc.constantFrom(-1n, 0n)
        )
        .map(([e, m, off]) => m * 5n * 10n ** BigInt(e - 2) + off),
      fc.bigInt({ min: 0n, max: 10n ** 18n })
    )
    const cases = fc.sample(
      fc
        .tuple(
          whole,
          fc.bigInt({ min: 0n, max: 999_999n }),
          fc.constantFrom('USD', 'ACUSD'),
          fc.constantFrom(...locales),
          fc.boolean()
        )
        .map(([units, minor, asset, locale, negative]) => {
          const scale = asset === 'USD' ? 2n : 6n
          const amount = units * 10n ** scale + (minor % 10n ** scale)
          return [negative ? -amount : amount, asset, locale] as const
        }),
      { numRuns: 3000, seed: 3 }
    )
    const show = (format: typeof formatMoney) =>
      cases.map(([amount, asset, locale]) =>
        format(amount, asset, { compact: true, locale })
      )
    const exact = show(formatMoney)
    vi.stubGlobal('Intl', floatingIntl())
    vi.resetModules()
    const { formatMoney: format } = await import('./format')
    expect(show(format)).toEqual(exact)
  })
})
