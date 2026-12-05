import 'server-only'

import type { Persona } from '~domain/demo/personas'

/**
 * How the demo personas (src/domain/demo/personas.ts) sign in. The
 * values are public on purpose: anyone can read them in this file, and
 * that is the point of a demo. They still never leave the server. The
 * marker above makes a build fail if a component that runs in the
 * browser imports this file, ESLint refuses the import from src/lib
 * and src/domain, and src/server/demo/credentials.test.ts checks both.
 *
 * Use them for the demo and for local development only: the seed, the
 * demo sign-in, `pnpm persona:code` and tests.
 */

/** The password of every persona. Public on purpose. */
export const PERSONA_PASSWORD = 'demo-demo-demo-demo'

/** The authenticator secret of a persona. Public on purpose. */
export function personaTotpSecret(persona: Pick<Persona, 'key'>): string {
  return `demo-authenticator-${persona.key}`
}
