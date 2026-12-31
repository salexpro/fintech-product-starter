import { API_ERROR_CODES } from '~lib/api/problem'
import { visitorsOf } from '~server/demo/own-visitors'
import { demoOnly } from '~server/demo/route-guard'
import { demoAuth, endSessionSoon, signInAsPersona } from '~server/demo/sign-in'
import { refuseStrangers } from '~server/demo/strangers'
import { whileThere } from '~server/demo/visitor'
import { continueAsDemoVisitorContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

export const POST = demoOnly(
  defineRoute(continueAsDemoVisitorContract)(async ({ request, body, db }) => {
    // A database that serves other people is not the demo's
    await refuseStrangers(db)
    // The cookie lets the browser in. The id only picks one of its own
    const visitor = (await visitorsOf(db, request)).find(
      ({ id }) => id === body.visitor
    )
    if (!visitor) {
      throw new ApiProblem({
        status: 404,
        code: API_ERROR_CODES.not_found,
        detail:
          'This customer is not here any more. The demo starts fresh every night.',
      })
    }
    const betterAuth = demoAuth()
    const { sessionCookie } = await whileThere(db, visitor.id, () =>
      signInAsPersona(betterAuth, visitor, request.headers)
    )
    // Once the new session exists, as for a persona
    await endSessionSoon(betterAuth, request.headers)
    return {
      status: 200,
      body: { name: visitor.name },
      headers: { 'set-cookie': sessionCookie },
    }
  })
)
