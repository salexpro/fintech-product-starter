/**
 * The assets the product holds and the instruments it trades.
 *
 * Every amount is a bigint count of the asset's minor unit. `scale` is
 * the number of decimal places that unit stands for: USD has scale 2, so
 * 1050n is ten dollars and fifty cents.
 *
 * The tickers and names are made up for the demo.
 */
export type AssetKind = 'fiat' | 'stablecoin' | 'equity'

export interface AssetDefinition {
  readonly code: string
  readonly kind: AssetKind
  readonly name: string
  /** Decimal places of the minor unit. */
  readonly scale: number
  /** Symbol written before the number, for assets that have one. */
  readonly symbol?: string
  /** Fewest and most decimals shown to people. Storage keeps them all. */
  readonly display: {
    readonly minDecimals: number
    readonly maxDecimals: number
  }
}

/** Shares are fractional: one millionth of a share is the smallest lot. */
export const SHARE_SCALE = 6

/** Prices are quoted in the quote asset with four decimals. */
export const PRICE_SCALE = 4

const equity = (code: string, name: string): AssetDefinition => ({
  code,
  kind: 'equity',
  name,
  scale: SHARE_SCALE,
  display: { minDecimals: 0, maxDecimals: SHARE_SCALE },
})

export const ASSETS = {
  USD: {
    code: 'USD',
    kind: 'fiat',
    name: 'US dollar',
    scale: 2,
    symbol: '$',
    display: { minDecimals: 2, maxDecimals: 2 },
  },
  ACUSD: {
    code: 'ACUSD',
    kind: 'stablecoin',
    name: 'Acme USD',
    scale: 6,
    display: { minDecimals: 2, maxDecimals: 6 },
  },
  ACME: equity('ACME', 'Acme Robotics'),
  NOVA: equity('NOVA', 'Nova Grid Power'),
  ORBT: equity('ORBT', 'Orbit Freight Lines'),
} as const satisfies Record<string, AssetDefinition>

export type AssetCode = keyof typeof ASSETS

export const ASSET_CODES = Object.keys(ASSETS) as AssetCode[]

export function isAssetCode(value: string): value is AssetCode {
  return Object.hasOwn(ASSETS, value)
}

export function getAsset(code: string): AssetDefinition {
  if (!isAssetCode(code)) {
    throw new RangeError(`Unknown asset: ${code}`)
  }
  return ASSETS[code]
}

export interface InstrumentDefinition {
  readonly symbol: string
  readonly name: string
  /** The asset that is bought and sold. */
  readonly baseAsset: AssetCode
  /** The asset that prices are quoted in. */
  readonly quoteAsset: AssetCode
  /** Decimal places of a price. */
  readonly priceScale: number
}

const stock = (symbol: 'ACME' | 'NOVA' | 'ORBT'): InstrumentDefinition => ({
  symbol,
  name: ASSETS[symbol].name,
  baseAsset: symbol,
  quoteAsset: 'USD',
  priceScale: PRICE_SCALE,
})

export const INSTRUMENTS = {
  ACME: stock('ACME'),
  NOVA: stock('NOVA'),
  ORBT: stock('ORBT'),
} as const satisfies Record<string, InstrumentDefinition>

export type InstrumentSymbol = keyof typeof INSTRUMENTS

export function getInstrument(symbol: string): InstrumentDefinition {
  if (!Object.hasOwn(INSTRUMENTS, symbol)) {
    throw new RangeError(`Unknown instrument: ${symbol}`)
  }
  return INSTRUMENTS[symbol as InstrumentSymbol]
}
