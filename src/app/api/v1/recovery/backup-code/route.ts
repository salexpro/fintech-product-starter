import type { Tx } from '~server/db/client'
import { signInWithBackupCodeContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { backInAnswer, wayBackIn } from '~server/recovery/route'
import { signInWithBackupCode } from '~server/recovery/sign-in'
import { kickBackgroundWork } from '~server/work'

export const POST = wayBackIn(
  defineRoute(signInWithBackupCodeContract)(
    async ({ auth, auditNow, body, db, now, request, requestId }) => {
      const back = await signInWithBackupCode(db as Tx, {
        auth,
        auditNow,
        code: body.code,
        headers: request.headers,
        now,
        requestId,
      })
      kickBackgroundWork()
      return backInAnswer(back)
    }
  )
)
