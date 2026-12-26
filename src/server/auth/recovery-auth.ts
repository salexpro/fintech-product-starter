import 'server-only'

import type { Executor, Tx } from '~server/db/client'

import type { AuthSession } from './adapter'

/**
 * The ways back into an account that the app runs itself: backup codes, a
 * link to a new password, and another authenticator app. What each of them
 * holds back, and who is told, is not decided here (src/server/recovery).
 *
 * Every method that takes `tx` runs on the caller's transaction. A try that
 * failed is counted all the same.
 */

/** A second factor, from somebody who is not signed in. */
export interface RecoveryProof {
  /** A code from the authenticator app, or one of the backup codes. */
  method: 'totp' | 'backup_code'
  code: string
}

/** A session that has begun, and the Set-Cookie value that carries it. */
export interface NewSession {
  id: string
  cookie: string
}

/** What an authenticator app takes, as a QR code or typed by hand. */
export interface AuthenticatorKey {
  /** The otpauth:// address. */
  uri: string
  /** The same secret as text. */
  manualKey: string
}

export type ConfirmAuthenticatorResult =
  | {
      ok: true
      /**
       * Whether it took the place of one that worked until now. The
       * passkeys and the old codes are gone then too.
       */
      isReplacement: boolean
      /** New ones, shown once. */
      backupCodes: string[]
    }
  | {
      ok: false
      reason:
        | 'not_started'
        /** Nothing is under way in this session, and an app is on. */
        | 'already_on'
        | 'wrong_code'
    }

/** Somebody a mail goes to. */
export interface MailRecipient {
  userId: string
  email: string
  /** Whether a new password will ask them for a second factor too. */
  hasSecondFactor: boolean
}

export interface RecoveryAuth {
  backupCodes: {
    /** How many still work and since when. Null for a person who has none. */
    of(
      db: Executor,
      userId: string
    ): Promise<{ left: number; madeAt: Date } | null>
    /** New ones, which end all the old. They are kept as hashes. */
    make(tx: Tx, userId: string, now: Date): Promise<string[]>
  }

  /**
   * Holds the person as they are until the transaction ends. A sign-in that
   * is under way waits before its session is written, and then finds out
   * that it came too late (better-auth/late-sign-in.ts). Call it before anything of
   * the person changes, or a session can slip in between.
   *
   * countTry comes before it, while the caller holds no row of the person,
   * also not the sign-in that waits. The count has a connection of its own,
   * and waits there for a recovery of this person that is about to end. If
   * that one waited for a row of the caller, both would wait for ever:
   * Postgres does not know that the two connections are one request, so it
   * sees no circle to break.
   */
  lock(tx: Tx, userId: string): Promise<void>
  /**
   * The same for somebody who is signed in. False when their session has
   * ended since the request began. Ask it before the request writes what
   * lets somebody in: a session from before a recovery must leave nothing.
   */
  lockSession(tx: Tx, session: AuthSession): Promise<boolean>
  /**
   * Counts a try at the second factor of a sign-in, before anybody looks
   * whether it is right. False after too many wrong ones in a row: right or
   * not, nothing gets in then. It commits at once, so ask it before a row of
   * the person is locked. A link has a count of its own (password.countTry).
   */
  countTry(userId: string, now: Date): Promise<boolean>
  /**
   * Whether a second factor is right. A backup code is used up by the
   * answer, in `tx`, and a right one ends the count.
   */
  check(
    tx: Tx,
    userId: string,
    proof: RecoveryProof,
    now: Date
  ): Promise<boolean>
  /** A sign-in that had the right password and waits for its code. */
  waitingSignIn: {
    /**
     * The one a request belongs to, by its headers. It uses nothing up and
     * locks nothing, so the try can be counted next.
     */
    find(
      db: Executor,
      headers: Headers,
      now: Date
    ): Promise<{ id: string; userId: string } | null>
    /** Uses it up, under the lock. False when it is over by then. */
    spend(tx: Tx, id: string, now: Date): Promise<boolean>
  }
  /**
   * Begins a session. With `mayChangeAuthenticator` it may set up another
   * app without a code of the old one, for a short while.
   */
  openSession(
    tx: Tx,
    input: {
      userId: string
      headers: Headers
      mayChangeAuthenticator: boolean
      now: Date
    }
  ): Promise<NewSession>

  password: {
    /** Writes down that somebody asked, and looks nobody up. */
    ask(tx: Tx, email: string, now: Date): Promise<{ requestId: string }>
    /** Whom a request is for, or null. For background work. */
    whoAsked(
      tx: Tx,
      requestId: string,
      now: Date
    ): Promise<MailRecipient | null>
    endRequest(tx: Tx, requestId: string): Promise<void>
    /**
     * A new link for a request, or null for a person who has enough of
     * them. It is kept at once, whatever becomes of the caller's
     * transaction, and each try of a request gets one of its own. Requests
     * for one person take turns until `tx` ends.
     */
    makeLink(
      tx: Tx,
      request: { userId: string; requestId: string },
      now: Date
    ): Promise<{ id: string; token: string } | null>
    /** Whose link this is, while it works. */
    ownerOf(db: Executor, token: string, now: Date): Promise<string | null>
    /** Counts a code tried with a link. False once it has had enough. */
    countTry(token: string, now: Date): Promise<boolean>
    /** Uses a link up, with every other one of the person. */
    spend(tx: Tx, token: string, now: Date): Promise<boolean>
    /** Slow on purpose, so call it before a row is locked. */
    hash(password: string): Promise<string>
    set(tx: Tx, userId: string, hash: string, now: Date): Promise<void>
  }

  authenticator: {
    /**
     * Whether this session came in with a backup code a short while ago, and
     * has set up no other app yet.
     */
    mayChange(db: Executor, sessionId: string, now: Date): Promise<boolean>
    /** Null in a session that may not. The one there is goes on working. */
    startOther(
      tx: Tx,
      session: AuthSession,
      now: Date
    ): Promise<AuthenticatorKey | null>
    /**
     * Turns on the app whose setup this person started, first or other, and
     * makes its backup codes.
     */
    confirm(
      tx: Tx,
      session: AuthSession,
      code: string,
      now: Date
    ): Promise<ConfirmAuthenticatorResult>
    /** Takes the app, the codes and the passkeys away. */
    remove(tx: Tx, userId: string, now: Date): Promise<{ passkeys: number }>
  }
}
