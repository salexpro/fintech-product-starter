import { freeFrom } from '../limits/copy'
import { PASSWORD_LINK_MINUTES, type RecoveryKind } from './recovery'

/**
 * What the app writes to people about getting back in. Plain text, and
 * nothing in it that somebody else could have typed, such as a name: the
 * app would send their words to a person who trusts it.
 */
export interface Mail {
  subject: string
  text: string
}

const MINUTE_MS = 60_000

const lines = (...paragraphs: string[]) => `${paragraphs.join('\n\n')}\n`

/**
 * When something happened, as "December 24, 14:05 UTC". Not rounded up, as a
 * moment to wait for is.
 */
const minuteOf = (at: Date) =>
  freeFrom(
    new Date(Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS),
    at,
    'UTC'
  )

/** The mail with the link. The only one that has a link in it. */
export function passwordLinkMail(input: {
  brand: string
  link: string
  hasSecondFactor: boolean
}): Mail {
  const { brand, link, hasSecondFactor } = input
  return {
    subject: `A new password for ${brand}`,
    text: lines(
      `Somebody asked for a new password for your ${brand} account. If it was you, open this link:`,
      link,
      `It works once, for ${PASSWORD_LINK_MINUTES} minutes.${hasSecondFactor ? ' Have your authenticator app or a backup code at hand. The new password counts only with a code.' : ''}`,
      'If it was not you, there is nothing to do. Your password stays as it is.'
    ),
  }
}

/** What lets somebody in besides the password and the app. */
export interface OtherWaysIn {
  passkeys: boolean
  /** Ones that are left. */
  backupCodes: boolean
}

/** The ones there are, as "passkeys and backup codes". Empty for none. */
const listOf = ({ passkeys, backupCodes }: OtherWaysIn, codes: string) =>
  [...(passkeys ? ['passkeys'] : []), ...(backupCodes ? [codes] : [])].join(
    ' and '
  )

const HAPPENED: Record<
  RecoveryKind,
  (
    brand: string,
    others: OtherWaysIn
  ) => {
    subject: string
    what: string
    /** What the owner has left to do or to look at. Empty for nothing. */
    ifItWasYou: string
  }
> = {
  backup_code: (brand, others) => {
    const also = listOf(others, 'other backup codes')
    return {
      subject: `Somebody signed in to ${brand} with a backup code`,
      what: `somebody signed in to your ${brand} account with your password and a backup code. Every other session has ended.`,
      ifItWasYou: `If it was you, set up your new authenticator app. Until then the old one still works${also && `, and so do your ${also}`}.`,
    }
  },
  new_password: (brand, others) => {
    const still = listOf(others, 'backup codes')
    return {
      subject: `Your ${brand} password was changed`,
      what: `somebody set a new password for your ${brand} account, through a link we sent to this address. Every other session has ended.`,
      // Somebody who was in the account may have left them there
      ifItWasYou:
        still &&
        `If it was you, look at the Security page. Your ${still} still work, also any that somebody else made.`,
    }
  },
  new_authenticator: (brand) => ({
    subject: `A new authenticator app for ${brand}`,
    what: `somebody set up a new authenticator app for your ${brand} account. The old app, the old backup codes and every passkey have stopped working, and every other session has ended.`,
    ifItWasYou:
      'If it was you, keep the new backup codes safe, and add your passkeys again where you want them.',
  }),
  second_factor_removed: (brand) => ({
    subject: `Your ${brand} account has no second factor now`,
    what: `we took the second factor of your ${brand} account away, after somebody asked us to and we checked that it was you. Your authenticator app, your backup codes and your passkeys have stopped working, and every session has ended.`,
    ifItWasYou:
      'If it was you, sign in with your password and set up a new authenticator app. Until then the password alone opens your account. Once the app is on, the time in which nothing can leave starts again.',
  }),
}

/**
 * That somebody got back into an account, to the address its owner had. It
 * has no link on purpose: nobody should learn to click one in a mail like
 * this.
 *
 * It says what goes on without the owner, and what still opens the account.
 * Whoever changes the password because somebody was in there has not put an
 * end to either.
 */
export function recoveryMail(input: {
  brand: string
  kind: RecoveryKind
  at: Date
  holdsUntil: Date
  /** What there is when the mail is written. */
  others: OtherWaysIn
}): Mail {
  const { brand, kind, at, holdsUntil, others } = input
  const { subject, what, ifItWasYou } = HAPPENED[kind](brand, others)
  return {
    subject,
    text: lines(
      `On ${minuteOf(at)}, ${what}`,
      `Nothing can leave the account until ${freeFrom(holdsUntil, at, 'UTC')}. You can look, trade and add money meanwhile.`,
      'A payment that has not gone out yet waits until then. After that it goes out by itself, unless we are still checking it. Tell us if one is not yours.',
      ...(ifItWasYou ? [ifItWasYou] : []),
      'If it was not you, contact support now, while nothing can leave. We stop the account at once.'
    ),
  }
}

/**
 * That somebody made new backup codes. With the password, one of them stands
 * in for the phone, so the owner hears of it, as of a recovery. It holds
 * nothing back.
 */
export function newCodesMail(input: { brand: string; at: Date }): Mail {
  const { brand, at } = input
  return {
    subject: `New backup codes for ${brand}`,
    text: lines(
      `On ${minuteOf(at)}, somebody who was signed in made new backup codes for your ${brand} account. Any from before have stopped working.`,
      'Nothing else has changed, and no payment waits because of it.',
      'If it was you, keep the new codes somewhere that is not your phone.',
      'If it was not you, contact support now. We stop the account at once.'
    ),
  }
}
