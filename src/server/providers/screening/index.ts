import 'server-only'

import { defineProvider } from '../registry'
import { createMockScreening } from './mock'
import type { ScreeningPort } from './port'

export * from './port'

/**
 * The screening provider: `screeningProvider.get().screen(request)`.
 * SCREENING_PROVIDER picks the adapter, and the mock is the default.
 */
export const screeningProvider = defineProvider<'screening', ScreeningPort>(
  'screening',
  { mock: () => createMockScreening() }
)
