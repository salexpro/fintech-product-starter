import type { components } from '~lib/api/schema.gen'

// Names for the shapes of the trading routes, from the generated schema

export type ApiInstrument = components['schemas']['Instrument']
export type ApiQuote = components['schemas']['Quote']
export type ApiOrder = components['schemas']['Order']
export type ApiOrderFill = components['schemas']['OrderFill']
export type ApiOrderGroup = components['schemas']['OrderGroup']
export type ApiTimelineEntry = components['schemas']['TimelineEntry']
