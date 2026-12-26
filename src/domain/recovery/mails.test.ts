import { describe, expect, it } from 'vitest'

import {
  newCodesMail,
  passwordLinkMail,
  recoveryMail,
  type OtherWaysIn,
} from './mails'
import { RECOVERY_KINDS, recoveryHoldEnds, type RecoveryKind } from './recovery'

const at = new Date('2026-12-24T14:05:10Z')
const holdsUntil = recoveryHoldEnds(at, 24)

describe('the mail with a link to a new password', () => {
  const link = 'https://app.example.org/new-password#token'

  it('says what it is, what it takes and what to do if it was not them', () => {
    const { subject, text } = passwordLinkMail({
      brand: 'Acme',
      link,
      hasSecondFactor: true,
    })
    expect(subject).toBe('A new password for Acme')
    // On a line of its own, so a mail program finds all of it
    expect(text.split('\n')).toContain(link)
    expect(text).toContain('once, for 20 minutes')
    expect(text).toContain('counts only with a code')
    expect(text).toContain('If it was not you, there is nothing to do.')
  })

  it('asks for no code when there is no second factor', () => {
    const { text } = passwordLinkMail({
      brand: 'Acme',
      link,
      hasSecondFactor: false,
    })
    expect(text).not.toContain('code')
  })
})

describe('the mail about new backup codes', () => {
  it('says what happened and what to do, and promises no hold', () => {
    const { subject, text } = newCodesMail({ brand: 'Acme', at })
    expect(subject).toBe('New backup codes for Acme')
    expect(text).toMatch(
      /^On December 24, 14:05 UTC, somebody who was signed in/
    )
    // Also for somebody who had none
    expect(text).toContain('Any from before have stopped working.')
    expect(text).toContain('no payment waits because of it')
    expect(text).not.toContain('Nothing can leave')
    expect(text).toContain('If it was not you, contact support now.')
    expect(text).not.toMatch(/https?:/)
  })
})

describe('the mail about a recovery', () => {
  const none = { passkeys: false, backupCodes: false }
  const mail = (kind: RecoveryKind, others: OtherWaysIn = none) =>
    recoveryMail({ brand: 'Acme', kind, at, holdsUntil, others })

  it.each(RECOVERY_KINDS)('says all of it for %s, and has no link', (kind) => {
    const { subject, text } = mail(kind)
    expect(subject).toContain('Acme')
    expect(text).toMatch(/^On December 24, 14:05 UTC, /)
    // Rounded up, so nobody is told a time that is too early
    expect(text).toContain(
      'Nothing can leave the account until December 25, 14:06 UTC.'
    )
    // What goes on without them
    expect(text).toContain(
      'A payment that has not gone out yet waits until then. After that it goes out by itself'
    )
    expect(text).toContain('If it was not you, contact support now')
    expect(text).not.toContain('nothing to do')
    expect(text).not.toMatch(/https?:/)
  })

  it('names what still opens the account after a new password, if there is any', () => {
    const lookAt = (others: OtherWaysIn) =>
      /look at the Security page\. Your (.+) still work/.exec(
        mail('new_password', others).text
      )?.[1]
    expect(lookAt({ passkeys: true, backupCodes: true })).toBe(
      'passkeys and backup codes'
    )
    expect(lookAt({ passkeys: true, backupCodes: false })).toBe('passkeys')
    expect(lookAt({ passkeys: false, backupCodes: true })).toBe('backup codes')
    expect(mail('new_password').text).not.toMatch(/passkey|backup code/)
    expect(mail('new_password').text).not.toContain('If it was you')
  })

  it('says after a backup code what works until the new app does', () => {
    expect(mail('backup_code').text).toContain(
      'Until then the old one still works.'
    )
    expect(
      mail('backup_code', { passkeys: true, backupCodes: true }).text
    ).toContain(
      'the old one still works, and so do your passkeys and other backup codes.'
    )
  })

  it('names nothing as working that the step has ended', () => {
    for (const kind of [
      'new_authenticator',
      'second_factor_removed',
    ] as const) {
      expect(mail(kind, { passkeys: true, backupCodes: true })).toEqual(
        mail(kind)
      )
    }
  })
})
