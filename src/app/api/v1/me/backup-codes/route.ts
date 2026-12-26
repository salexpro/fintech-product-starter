import type { Tx } from '~server/db/client'
import {
  getBackupCodesContract,
  renewBackupCodesContract,
} from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { renewBackupCodes } from '~server/recovery/authenticator'
import { requireRecovery } from '~server/recovery/problems'
import { kickBackgroundWork } from '~server/work'

export const GET = defineRoute(getBackupCodesContract)(async ({
  auth,
  db,
  session,
}) => {
  const codes = await requireRecovery(auth).backupCodes.of(db, session.user.id)
  return {
    status: 200,
    body: {
      backupCodes: codes && {
        left: codes.left,
        madeAt: codes.madeAt.toISOString(),
      },
    },
  }
})

export const POST = defineRoute(renewBackupCodesContract)(async ({
  audit,
  auth,
  db,
  now,
  session,
}) => {
  const input = { audit, auth, now, session }
  const backupCodes = await renewBackupCodes(db as Tx, input)
  kickBackgroundWork()
  return {
    status: 201,
    // In this answer only: what is kept for a repeat has null
    body: { backupCodes: null },
    once: { backupCodes },
  }
})
