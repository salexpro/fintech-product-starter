// Builds the app with the settings of an end-to-end run (settings.ts).
// The config runs it before it starts the app, and CI runs it once and
// hands the build to its shards, which start it with E2E_BUILD=skip:
//
//   pnpm exec tsx test/e2e/support/build.ts          demo mode off
//   pnpm exec tsx test/e2e/support/build.ts --demo   the run in demo mode
import { execFileSync } from 'node:child_process'

import { appEnv, demo } from './settings'

execFileSync('pnpm', ['build'], {
  env: {
    ...process.env,
    ...(process.argv.includes('--demo') ? demo.appEnv : appEnv),
  },
  stdio: 'inherit',
})
