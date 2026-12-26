import { DEMO_LIMIT_CODES } from '~domain/demo/limits'
import {
  DEMO_PERSON_FIXED_COPY,
  isDemoPersonaId,
} from '~domain/demo/person-fixed'
import {
  AUTHENTICATOR_SETUPS_PER_VISITOR,
  DEMO_ERROR_CODES,
} from '~domain/demo/visitors'
import { API_ERROR_CODES } from '~lib/api/problem'
import { demoOnly } from '~server/demo/route-guard'
import { demoAuth } from '~server/demo/sign-in'
import {
  countSetupStart,
  isVisitorId,
  refuseUntilTheDemoIsSetUp,
  SetupRefusedError,
  startVisitorAuthenticatorSetup,
  whileThere,
} from '~server/demo/visitor'
import { startDemoAuthenticatorSetupContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

const unavailable = (detail: string) =>
  new ApiProblem({
    status: 409,
    code: DEMO_ERROR_CODES.setup_unavailable,
    detail,
  })

export const POST = demoOnly(
  defineRoute(startDemoAuthenticatorSetupContract)(
    async ({ request, session, db, now }) => {
      await refuseUntilTheDemoIsSetUp(db)
      const userId = session.user.id
      if (isDemoPersonaId(userId)) {
        throw new ApiProblem({
          status: 403,
          code: DEMO_LIMIT_CODES.person_fixed,
          detail: DEMO_PERSON_FIXED_COPY.signIn,
        })
      }
      if (!isVisitorId(userId)) {
        throw new ApiProblem({
          status: 404,
          code: API_ERROR_CODES.not_found,
          detail: 'This is for someone who started as a new customer.',
        })
      }
      if (session.user.twoFactorEnabled) {
        throw unavailable('Your authenticator app is set up already.')
      }
      // Each start checks the visitor's password, which costs a hash
      if (!(await countSetupStart(db, userId, now))) {
        throw new ApiProblem({
          status: 429,
          code: DEMO_ERROR_CODES.setup_limit,
          detail: `You started setting up an authenticator app ${AUTHENTICATOR_SETUPS_PER_VISITOR} times, which is as often as a new customer can. Start as a new customer to try again.`,
        })
      }
      try {
        const started = await whileThere(db, userId, () =>
          startVisitorAuthenticatorSetup(demoAuth(), userId, request.headers)
        )
        return { status: 200, body: started }
      } catch (error) {
        if (error instanceof SetupRefusedError) {
          throw unavailable(
            'An authenticator app cannot be set up for this customer. Start as a new customer to try it.'
          )
        }
        throw error
      }
    }
  )
)
