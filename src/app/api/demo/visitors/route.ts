import { demoOnly, givesJourney } from '~server/demo/route-guard'
import {
  demoAuth,
  endSessionSoon,
  signInWithPassword,
} from '~server/demo/sign-in'
import { refuseStrangers } from '~server/demo/strangers'
import {
  createVisitor,
  refuseUntilTheDemoIsSetUp,
  whileThere,
} from '~server/demo/visitor'
import { startDemoVisitorContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { clientAddressKey } from '~server/http/rate-limit'
import { getRouteRuntime } from '~server/http/runtime'

export const POST = demoOnly(
  givesJourney(
    defineRoute(startDemoVisitorContract)(async ({ request, now, db }) => {
      await refuseUntilTheDemoIsSetUp(db)
      // A database that serves other people is not the demo's
      await refuseStrangers(db)
      const betterAuth = demoAuth()
      // On a transaction of its own, which commits before the sign-in
      // below can find the new user (see createVisitor)
      const visitor = await createVisitor(getRouteRuntime().db, betterAuth, {
        addressKey: clientAddressKey(request.headers),
        now,
        request,
      })
      const { sessionCookie } = await whileThere(db, visitor.id, () =>
        signInWithPassword(
          betterAuth,
          { email: visitor.email, password: visitor.password },
          request.headers
        )
      )
      // Once the new session exists, as for a persona
      await endSessionSoon(betterAuth, request.headers)
      return {
        status: 201,
        body: { name: visitor.name },
        headers: { 'set-cookie': sessionCookie },
      }
    })
  )
)
