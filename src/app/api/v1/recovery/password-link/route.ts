import type { Tx } from '~server/db/client'
import { askForNewPasswordContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { askForNewPassword } from '~server/recovery/password'
import { wayBackIn } from '~server/recovery/route'
import { kickBackgroundWork } from '~server/work'

export const POST = wayBackIn(
  defineRoute(askForNewPasswordContract)(async ({ auth, body, db, now }) => {
    // A write route always runs in a transaction
    await askForNewPassword(db as Tx, { auth, email: body.email, now })
    // For every address, or the work that follows would tell them apart
    kickBackgroundWork()
    return { status: 202, body: {} }
  })
)
