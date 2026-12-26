import 'server-only'

import type { Db, Executor } from '~server/db/client'

import type { RecoveryAuth } from '../recovery-auth'
import type { BetterAuth } from './auth'
import { backupCodesOf, makeBackupCodes, spendBackupCode } from './backup-codes'
import {
  askForPassword,
  countLinkTry,
  endPasswordRequest,
  hashPassword,
  makePasswordLink,
  ownerOfPasswordLink,
  setPassword,
  spendPasswordLink,
  whoAskedForPassword,
} from './password-links'
import {
  findWaitingSignIn,
  mayChangeAuthenticator,
  openRecoveredSession,
  spendWaitingSignIn,
} from './recovered-session'
import {
  clearTries,
  confirmAuthenticator,
  confirmedSecret,
  countTry,
  matchStored,
  removeSecondFactor,
  startOtherAuthenticator,
} from './second-factor'
import { lockSession, lockUser } from './user-lock'

/** The ways back in, over the tables Better Auth keeps people in. */
export function createRecovery({
  auth,
  immediateDb,
}: {
  auth: BetterAuth
  /** For what counts although the request is rolled back (getImmediateDb). */
  immediateDb: Db
}): RecoveryAuth {
  const isCodeOfApp = async (
    db: Executor,
    userId: string,
    code: string,
    now: Date
  ) => {
    const secret = await confirmedSecret(db, userId)
    return (
      secret !== null && (await matchStored(auth, secret, code, now)) !== null
    )
  }

  return {
    backupCodes: { of: backupCodesOf, make: makeBackupCodes },

    lock: lockUser,
    lockSession,
    countTry: (userId, now) => countTry(immediateDb, userId, now),
    async check(tx, userId, { method, code }, now) {
      const isRight =
        method === 'backup_code'
          ? await spendBackupCode(tx, userId, code, now)
          : await isCodeOfApp(tx, userId, code, now)
      if (isRight) await clearTries(tx, userId)
      return isRight
    },
    waitingSignIn: {
      find: (db, headers, now) => findWaitingSignIn(auth, db, headers, now),
      spend: spendWaitingSignIn,
    },
    openSession: (tx, input) => openRecoveredSession(auth, tx, input),

    password: {
      ask: askForPassword,
      whoAsked: whoAskedForPassword,
      endRequest: endPasswordRequest,
      makeLink: (tx, request, now) =>
        makePasswordLink(tx, immediateDb, request, now),
      ownerOf: ownerOfPasswordLink,
      countTry: (token, now) => countLinkTry(immediateDb, token, now),
      spend: spendPasswordLink,
      hash: (password) => hashPassword(auth, password),
      set: setPassword,
    },

    authenticator: {
      mayChange: mayChangeAuthenticator,
      startOther: (tx, session, now) =>
        startOtherAuthenticator(auth, tx, session, now),
      confirm: (tx, session, code, now) =>
        confirmAuthenticator(auth, tx, session, code, now),
      remove: removeSecondFactor,
    },
  }
}
