import 'server-only'

import { serverEnv } from '~server/env'

import { defineProvider } from '../registry'
import { createMockAlerts } from './mock'
import type { AlertsPort } from './port'
import { createAlertWebhook } from './webhook'

export * from './port'

/**
 * Where a message about a problem goes. `ALERTS_PROVIDER` picks the
 * adapter, and the mock is the default (docs/providers/alerts.md).
 */
export const alertsProvider = defineProvider<'alerts', AlertsPort>('alerts', {
  mock: () => createMockAlerts(),
  // validateEnv refuses to start without the address
  webhook: () => createAlertWebhook(serverEnv().ALERT_WEBHOOK_URL!),
})
