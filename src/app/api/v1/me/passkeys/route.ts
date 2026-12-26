import { PASSKEY_ERROR_CODES } from '~domain/passkeys/passkey'
import {
  passkeyAudit,
  passkeyLimitReached,
  passkeyView,
  requirePasskeys,
} from '~server/auth/passkey-route'
import {
  addPasskeyContract,
  listPasskeysContract,
} from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem, notSignedIn } from '~server/http/problem'

export const GET = defineRoute(listPasskeysContract)(async ({
  auth,
  credentialKind,
  session,
  db,
}) => {
  const passkeys = await requirePasskeys(auth, credentialKind).list(
    db,
    session.user.id
  )
  return { status: 200, body: { passkeys: passkeys.map(passkeyView) } }
})

export const POST = defineRoute(addPasskeyContract)(async ({
  auth,
  credentialKind,
  session,
  request,
  body,
  db,
  now,
  audit,
}) => {
  const result = await requirePasskeys(auth, credentialKind).enrol(
    db,
    session,
    body,
    { url: request.url, now }
  )
  if (!result.ok) {
    throw {
      not_verified: () =>
        new ApiProblem({
          status: 422,
          code: PASSKEY_ERROR_CODES.not_verified,
          detail: 'That passkey could not be checked. Start again.',
        }),
      already_added: () =>
        new ApiProblem({
          status: 409,
          code: PASSKEY_ERROR_CODES.already_added,
          detail: 'This passkey was added before.',
        }),
      limit_reached: passkeyLimitReached,
      session_ended: notSignedIn,
    }[result.reason]()
  }
  const { passkey } = result
  await audit({
    action: 'auth.passkey.added',
    entity: { type: 'passkey', id: passkey.id },
    severity: 'medium',
    after: passkeyAudit(passkey),
  })
  return { status: 201, body: { passkey: passkeyView(passkey) } }
})
