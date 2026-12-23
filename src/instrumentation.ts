/**
 * Runs once when the server starts. A bad or placeholder setting stops
 * the boot here, before any request is served, and so does a ledger that
 * is in another store than the settings say.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { validateEnvOrExit } = await import('./server/env')
    validateEnvOrExit()
    const { chooseLedgerStoreOrExit } = await import('./server/ledger/choice')
    await chooseLedgerStoreOrExit()
  }
}
