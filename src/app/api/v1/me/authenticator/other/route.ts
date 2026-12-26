import type { Tx } from '~server/db/client'
import { startOtherAuthenticatorContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { startOtherAuthenticator } from '~server/recovery/authenticator'

export const POST = defineRoute(startOtherAuthenticatorContract)(
  async ({ auth, db, now, session }) => ({
    status: 200,
    body: await startOtherAuthenticator(db as Tx, { auth, session, now }),
  })
)
