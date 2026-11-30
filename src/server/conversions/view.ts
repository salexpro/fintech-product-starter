import 'server-only'

import {
  conversionAssets,
  conversionDisplayState,
  conversionReasonCopy,
  describeConversionMove,
} from '~domain/conversions/conversion'
import { acusdFor } from '~domain/ledger/templates'
import { ASSETS } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import type { TimelineEntry } from '~domain/shared/timeline'
import type { StateTransition } from '~server/transitions/record'
import { toTimeline } from '~server/transitions/timeline'

import type { Conversion } from './store'

/** A conversion as the API sends it. */
export function conversionView(conversion: Conversion) {
  const { from, to } = conversionAssets(conversion.direction)
  return {
    id: conversion.id,
    direction: conversion.direction,
    from,
    to,
    usdAmount: formatDecimal(conversion.usdAmount, ASSETS.USD.scale),
    acusdAmount: formatDecimal(
      acusdFor(conversion.usdAmount),
      ASSETS.ACUSD.scale
    ),
    state: conversion.state,
    displayState: conversionDisplayState(conversion.state),
    reasonCode: conversion.reasonCode,
    reason: conversionReasonCopy(conversion.reasonCode),
    createdAt: conversion.createdAt.toISOString(),
    updatedAt: conversion.updatedAt.toISOString(),
    version: conversion.version,
  }
}

/** The moves of a conversion, in words for the customer. */
export function conversionTimeline(
  conversion: Pick<Conversion, 'direction'>,
  transitions: readonly StateTransition[]
): TimelineEntry[] {
  const entries = toTimeline(transitions, (transition) =>
    describeConversionMove(
      { toState: transition.toState, reason: transition.reason },
      conversion
    )
  )
  return entries.map((entry, index) =>
    entry.tone === 'current' && index < entries.length - 1
      ? { ...entry, tone: 'done' as const }
      : entry
  )
}
