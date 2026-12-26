import {
  passkeyAudit,
  passkeyNotFound,
  passkeyView,
  requirePasskeys,
} from '~server/auth/passkey-route'
import { renamePasskeyContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const PATCH = defineRoute(renamePasskeyContract)(async ({
  auth,
  credentialKind,
  session,
  params,
  body,
  db,
  audit,
}) => {
  const renamed = await requirePasskeys(auth, credentialKind).rename(
    db,
    session.user.id,
    params.passkeyId,
    body.name
  )
  if (!renamed) throw passkeyNotFound()
  const { before, passkey } = renamed
  await audit({
    action: 'auth.passkey.renamed',
    entity: { type: 'passkey', id: passkey.id },
    before: passkeyAudit(before),
    after: passkeyAudit(passkey),
  })
  return { status: 200, body: { passkey: passkeyView(passkey) } }
})
