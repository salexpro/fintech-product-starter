import type { Tx } from '~server/db/client'
import { setNewPasswordContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { setNewPassword } from '~server/recovery/password'
import { backInAnswer, wayBackIn } from '~server/recovery/route'
import { kickBackgroundWork } from '~server/work'

export const POST = wayBackIn(
  defineRoute(setNewPasswordContract)(
    async ({ auth, auditNow, body, db, now, request, requestId }) => {
      const back = await setNewPassword(db as Tx, {
        ...body,
        proof: body.proof,
        auth,
        auditNow,
        headers: request.headers,
        now,
        requestId,
      })
      kickBackgroundWork()
      return backInAnswer(back)
    }
  )
)
