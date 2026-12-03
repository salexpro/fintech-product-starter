import { authenticatorPersonaOf } from '~server/demo/authenticator'
import { demoMode } from '~server/demo/mode'
import { getPageAccess } from '~server/pages/access'

import { DemoAuthenticatorPanel } from './DemoAuthenticatorPanel'

/**
 * The demo authenticator at the bottom of the app shell, for a demo
 * person who has an authenticator app. Outside demo mode, and for
 * anyone else, it renders nothing and asks the server for nothing.
 */
export async function DemoAuthenticator() {
  if (!demoMode()) return null
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  if (!authenticatorPersonaOf(access.session.user)) return null
  return <DemoAuthenticatorPanel />
}
