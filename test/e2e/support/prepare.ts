// Builds the database of an end-to-end run before the app starts, which the
// global setup otherwise does after (global-setup.ts). Run by
// playwright.config.ts:
//
//   pnpm exec tsx --conditions=react-server test/e2e/support/prepare.ts
import { prepareDatabase } from './database'

void prepareDatabase()
