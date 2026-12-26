import { readPasswordLinkContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { readPasswordLink } from '~server/recovery/password'
import { wayBackIn } from '~server/recovery/route'

export const POST = wayBackIn(
  defineRoute(readPasswordLinkContract)(async ({ auth, body, db, now }) => {
    const { hasSecondFactor } = await readPasswordLink(db, {
      auth,
      token: body.token,
      now,
    })
    return { status: 200, body: { needsCode: hasSecondFactor } }
  })
)
