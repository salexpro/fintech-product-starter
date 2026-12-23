import { prepareDatabase } from './database'
import { onTigerBeetle, remoteBaseUrl } from './settings'

/**
 * Runs once before the tests: builds the database every spec file
 * starts from. A run against a deployment has no database here, and
 * runs only the smoke tests, which change nothing. With the ledger in
 * TigerBeetle the app does not start without its database, so that one is
 * there by now (prepare.ts).
 */
export default async function globalSetup() {
  if (remoteBaseUrl || onTigerBeetle) return
  await prepareDatabase()
}
