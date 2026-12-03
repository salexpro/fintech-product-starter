import 'server-only'

import { serverEnv, type ServerEnv } from '~server/env'

/**
 * Whether this deployment is the public demo: DEMO_MODE=on. Everything
 * that exists only for the demo asks this, and nothing else. When it
 * is false, that thing does nothing: a demo route answers 404, a demo
 * script refuses, and a demo element renders nothing.
 *
 * The boot check in validateEnv has already refused to start a demo
 * without the settings it needs (see demoModeProblems in
 * src/server/env.ts). See docs/demo.md.
 */
export function demoMode(env: ServerEnv = serverEnv()): boolean {
  return env.DEMO_MODE === 'on'
}
