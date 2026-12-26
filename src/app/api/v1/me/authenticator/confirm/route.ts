import type { Tx } from '~server/db/client'
import { confirmAuthenticatorContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { confirmAuthenticator } from '~server/recovery/authenticator'
import { kickBackgroundWork } from '~server/work'

export const POST = defineRoute(confirmAuthenticatorContract)(async ({
  audit,
  auth,
  body,
  db,
  now,
  requestId,
  session,
}) => {
  const { backupCodes, holdsUntil } = await confirmAuthenticator(db as Tx, {
    audit,
    auth,
    code: body.code,
    now,
    requestId,
    session,
  })
  if (holdsUntil) kickBackgroundWork()
  return {
    status: 200,
    body: {
      backupCodes,
      nothingLeavesUntil: holdsUntil?.toISOString() ?? null,
    },
  }
})
