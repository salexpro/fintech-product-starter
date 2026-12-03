import { prepareDatabase } from './database'
import { remoteBaseUrl } from './settings'

/**
 * Runs once before the tests: builds the database every spec file
 * starts from. A run against a deployment has no database here, and
 * runs only the smoke tests, which change nothing.
 */
export default async function globalSetup() {
  if (remoteBaseUrl) return
  await prepareDatabase()
}
