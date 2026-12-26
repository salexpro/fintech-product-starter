import { Typography } from '@acme/ui'
import { DEMO_SWITCH_COPY } from '~domain/demo/limits'
import { demoMode } from '~server/demo/mode'

/**
 * One line above the switches of the outbox screen, in demo mode only:
 * a switch turns itself back off after a while there
 * (src/server/demo/switches.ts). Renders nothing otherwise.
 */
export function DemoSwitchesNote() {
  if (!demoMode()) return null
  return (
    <Typography variant="body-sm" tone="muted">
      {DEMO_SWITCH_COPY}
    </Typography>
  )
}
