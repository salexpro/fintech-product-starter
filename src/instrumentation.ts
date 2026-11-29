/**
 * Runs once when the server starts. A bad or placeholder setting stops
 * the boot here, before any request is served.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { validateEnvOrExit } = await import('./server/env')
    validateEnvOrExit()
  }
}
