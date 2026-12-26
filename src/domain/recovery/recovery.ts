/**
 * The ways back into an account, and what each of them holds back.
 *
 * Whoever lost the password or the phone has to get in again, and so does a
 * thief who has one of them. So a recovery opens the account and not the
 * money: for a day nothing leaves, and the owner hears of it at the address
 * they had (docs/adr/0027-recovery-opens-the-door-not-the-safe.md).
 */
export const RECOVERY_KINDS = [
  /** Somebody signed in with a backup code instead of the app's. */
  'backup_code',
  /** Somebody set a new password through a link sent by mail. */
  'new_password',
  /**
   * Somebody set up an app in place of another: after a backup code, or
   * after staff took the last one away.
   */
  'new_authenticator',
  /** Staff took the second factor away, two of them. */
  'second_factor_removed',
] as const
export type RecoveryKind = (typeof RECOVERY_KINDS)[number]

const HOUR_MS = 60 * 60_000

/**
 * Until when nothing leaves after a step of a recovery. Each step counts
 * from its own moment, so the day starts again with the last of them.
 */
export const recoveryHoldEnds = (at: Date, hours: number): Date =>
  new Date(at.getTime() + hours * HOUR_MS)

/** What a person gives up for a while, said before they decide to. */
export const recoveryHoldNote = (hours: number): string =>
  `For ${hours === 1 ? 'an hour' : `${hours} hours`} after this nothing can leave your account, to keep your money safe. You can still look, trade and add money.`

/**
 * How long a session that began with a backup code may set up another app. A
 * session can go on for weeks, and whoever stole it then must not be able to
 * put their own app in place of the owner's.
 */
export const NEW_APP_MINUTES = 60

/** How long a link to a new password works. */
export const PASSWORD_LINK_MINUTES = 20

/**
 * How long a request for such a link is answered. The waits between all the
 * tries of the outbox come to two hours at the most, so a mail service that is
 * back by then still sends it. When runs are far apart the request ends first,
 * and then the event of one that was tried fails all the same
 * (onPasswordAsked).
 */
export const PASSWORD_REQUEST_HOURS = 3

/** How many wrong codes a link takes before it is worth nothing. */
export const PASSWORD_LINK_TRIES = 5

/**
 * How many links one person has at a time. Whoever asks for more gets the
 * same answer and no mail, so nobody can fill another's inbox. One that a
 * wrong code came with counts for an hour, however short it works: a new
 * link must not be a way to go on guessing.
 */
export const PASSWORD_LINKS_AT_A_TIME = 3

/** The shortest and the longest password an account can have. */
export const PASSWORD_MIN_LENGTH = 12
export const PASSWORD_MAX_LENGTH = 128

export const RECOVERY_ERROR_CODES = {
  /** The sign-in that waited for a code is over. Begin with the password. */
  sign_in_again: 'SIGN_IN_AGAIN',
  /** The code from the app or from the list is wrong, or was used. */
  code_wrong: 'RECOVERY_CODE_WRONG',
  /** Too many wrong codes in a row. Nobody gets in with one for a while. */
  locked: 'SECOND_FACTOR_LOCKED',
  /** The link was used, is too old, or never was one. */
  link_not_good: 'PASSWORD_LINK_NOT_GOOD',
  /** The account has a second factor, and the request named none. */
  code_required: 'RECOVERY_CODE_REQUIRED',
  /** This session did not come in with a backup code. */
  not_recovered: 'NOT_A_RECOVERED_SESSION',
  /** The setup of an authenticator was not started, or took too long. */
  setup_not_started: 'AUTHENTICATOR_SETUP_NOT_STARTED',
  /** There is no setup to finish, and the account has an app that is on. */
  already_on: 'AUTHENTICATOR_ALREADY_ON',
  /** There is no authenticator app, so there is nothing to back up. */
  no_authenticator: 'AUTHENTICATOR_REQUIRED',
  /** Staff asked to take away what the customer does not have. */
  no_second_factor: 'NO_SECOND_FACTOR',
} as const
export type RecoveryErrorCode =
  (typeof RECOVERY_ERROR_CODES)[keyof typeof RECOVERY_ERROR_CODES]
