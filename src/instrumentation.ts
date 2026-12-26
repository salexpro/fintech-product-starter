/**
 * Runs once when the server starts. A bad or placeholder setting stops
 * the boot here, before any request is served. So does a ledger that is
 * not in TigerBeetle when the settings say so. One that is there when they
 * say Postgres ends the process soon after the start, and nothing can be
 * posted until then.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { validateEnvOrExit } = await import('./server/env')
    validateEnvOrExit()
    const { chooseLedgerStoreOrExit } = await import('./server/ledger/choice')
    await chooseLedgerStoreOrExit()
  }
}
