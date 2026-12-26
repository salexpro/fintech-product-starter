import 'server-only'

import { mockStore, type MockStoreOptions } from '../mock'
import type { AlertsPort } from './port'

/** What the mock keeps of a message. */
interface MockAlertMessage extends Record<string, string> {
  alertId: string
  kind: string
  severity: string
  text: string
}

/**
 * A channel nobody listens to: it takes every message and keeps it. The
 * console shows what was sent, and says that nothing left the app.
 */
export function createMockAlerts(options: MockStoreOptions = {}): AlertsPort {
  const taken = mockStore<MockAlertMessage>('alerts', options)
  return {
    async send({ id, ...message }) {
      await taken.create({
        reference: `mock_alert_${id}`,
        idempotencyKey: id,
        data: message,
      })
    },
  }
}
