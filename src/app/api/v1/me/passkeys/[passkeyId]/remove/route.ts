import {
  passkeyAudit,
  passkeyNotFound,
  passkeyView,
  requirePasskeys,
} from '~server/auth/passkey-route'
import { removePasskeyContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const POST = defineRoute(removePasskeyContract)(async ({
  auth,
  credentialKind,
  session,
  params,
  db,
  audit,
}) => {
  const passkey = await requirePasskeys(auth, credentialKind).remove(
    db,
    session.user.id,
    params.passkeyId
  )
  if (!passkey) throw passkeyNotFound()
  await audit({
    action: 'auth.passkey.removed',
    entity: { type: 'passkey', id: passkey.id },
    severity: 'medium',
    before: passkeyAudit(passkey),
  })
  return { status: 200, body: { passkey: passkeyView(passkey) } }
})
