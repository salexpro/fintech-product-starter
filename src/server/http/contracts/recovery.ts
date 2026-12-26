import 'server-only'

import { z } from 'zod'

import {
  BACKUP_CODE_COUNT,
  BACKUP_CODE_MAX_TYPED,
} from '~domain/recovery/backup-codes'
import {
  NEW_APP_MINUTES,
  PASSWORD_LINK_MINUTES,
  PASSWORD_LINK_TRIES,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  RECOVERY_ERROR_CODES,
} from '~domain/recovery/recovery'
import { STEP_UP_ERROR_CODES } from '~domain/step-up/policy'

import { defineContract } from '../contract'

/** A code from an app, or a backup code. Longer texts are not looked at. */
const codeSchema = z.string().trim().min(1).max(BACKUP_CODE_MAX_TYPED)

/** Longer than a real one, so one cut short is a link that does not work. */
const tokenSchema = z.string().min(1).max(256).meta({
  description: 'What follows the `#` in the link of the mail.',
})

const backInSchema = z
  .object({
    nothingLeavesUntil: z.iso.datetime().meta({
      description:
        'No withdrawal goes out before this, whoever asks for it. The owner of the account was told by mail.',
    }),
    needsAuthenticator: z.boolean().meta({
      description:
        'A backup code let the person in. This session can set up another authenticator app without a code of the old one.',
    }),
    backupCodesLeft: z.int().min(0),
  })
  .meta({
    id: 'BackIn',
    description:
      'The person is signed in. The cookie of the new session comes with it, and every other session has ended.',
  })

const notOffered = {
  status: 400,
  code: STEP_UP_ERROR_CODES.not_supported,
  description: 'The identity provider has its own way back into an account.',
} as const

const codeWrong = {
  status: 422,
  code: RECOVERY_ERROR_CODES.code_wrong,
  description:
    'The code is wrong or was used before. Both read the same, and both count as a wrong try.',
} as const

const locked = {
  status: 429,
  code: RECOVERY_ERROR_CODES.locked,
  description:
    'Ten wrong codes in a row. No code signs anybody in for 15 minutes, a right one included.',
} as const

const linkNotGood = {
  status: 410,
  code: RECOVERY_ERROR_CODES.link_not_good,
  description:
    'The link was used, is too old, had too many wrong codes, or never was one. All of these read the same.',
} as const

export const askForNewPasswordContract = defineContract({
  operationId: 'askForNewPassword',
  method: 'POST',
  path: '/api/v1/recovery/password-link',
  summary: 'Ask for a link to a new password',
  description: `The answer is the same for every address, and comes as fast: nobody is looked up before it is sent. If there is an account, its owner gets a mail with a link that works once, for ${PASSWORD_LINK_MINUTES} minutes.`,
  tag: 'Recovery',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 10, windowSeconds: 600 },
  request: {
    body: z.object({ email: z.string().trim().pipe(z.email().max(254)) }),
  },
  responses: {
    202: {
      description: 'Taken. It says nothing about whether there is an account.',
      body: z.object({}),
    },
  },
  problems: [notOffered],
})

export const readPasswordLinkContract = defineContract({
  operationId: 'readPasswordLink',
  method: 'POST',
  path: '/api/v1/recovery/password-link/read',
  summary: 'What a link to a new password still needs',
  description:
    'For the page the link opens. It uses nothing up. The token is in the body, so that it is in no address and in no log.',
  tag: 'Recovery',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 600 },
  request: { body: z.object({ token: tokenSchema }) },
  responses: {
    200: {
      description: 'The link works.',
      body: z.object({
        needsCode: z.boolean().meta({
          description:
            'The account has a second factor, and the new password counts only with it.',
        }),
      }),
    },
  },
  problems: [notOffered, linkNotGood],
})

export const setNewPasswordContract = defineContract({
  operationId: 'setNewPassword',
  method: 'POST',
  path: '/api/v1/recovery/password',
  summary: 'Set a new password with a link',
  description: `Signs the person in and ends every other session. An account with a second factor needs a code of its app, or a backup code, which is used up. After ${PASSWORD_LINK_TRIES} wrong codes the link is worth nothing. The lock after ten wrong codes at sign-in does not count here, and a right code ends it.`,
  tag: 'Recovery',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 20, windowSeconds: 600 },
  request: {
    body: z.object({
      token: tokenSchema,
      password: z
        .string()
        .min(PASSWORD_MIN_LENGTH, {
          error: `Use at least ${PASSWORD_MIN_LENGTH} characters`,
        })
        .max(PASSWORD_MAX_LENGTH, {
          error: `Use at most ${PASSWORD_MAX_LENGTH} characters`,
        }),
      proof: z
        .object({
          method: z.enum(['totp', 'backup_code']),
          code: codeSchema,
        })
        .optional()
        .meta({
          description:
            'The second factor, where `needsCode` was true. Not read for an account without one.',
        }),
    }),
  },
  responses: {
    200: {
      description: 'The new password counts, and the person is signed in.',
      body: backInSchema,
    },
  },
  problems: [
    notOffered,
    linkNotGood,
    codeWrong,
    {
      status: 422,
      code: RECOVERY_ERROR_CODES.code_required,
      description: 'The account has a second factor, and `proof` is missing.',
    },
  ],
})

export const signInWithBackupCodeContract = defineContract({
  operationId: 'signInWithBackupCode',
  method: 'POST',
  path: '/api/v1/recovery/backup-code',
  summary: 'Sign in with a backup code instead of the authenticator app',
  description:
    'The second step of a sign-in, for somebody without their phone. It needs the cookie the right password gave a moment ago. A backup code is good here once, and never for a payment.',
  tag: 'Recovery',
  auth: 'public',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 20, windowSeconds: 600 },
  request: { body: z.object({ code: codeSchema }) },
  responses: {
    200: { description: 'The person is signed in.', body: backInSchema },
  },
  problems: [
    notOffered,
    {
      status: 401,
      code: RECOVERY_ERROR_CODES.sign_in_again,
      description:
        'No sign-in waits for a code, or it waited longer than ten minutes. Begin with the password.',
    },
    codeWrong,
    locked,
  ],
})

/** The codes themselves. In one answer and never again. */
const newCodesSchema = z.array(z.string()).length(BACKUP_CODE_COUNT).meta({
  description:
    'Shown once. The server keeps hashes, so nobody can read them again.',
})

export const getBackupCodesContract = defineContract({
  operationId: 'getBackupCodes',
  method: 'GET',
  path: '/api/v1/me/backup-codes',
  summary: 'How many backup codes the caller has left',
  tag: 'Recovery',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 60, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'How many still work. Never the codes.',
      body: z.object({
        backupCodes: z
          .object({
            left: z.int().min(0).max(BACKUP_CODE_COUNT),
            madeAt: z.iso.datetime(),
          })
          .nullable()
          .meta({ description: 'Null for a person who never had any.' }),
      }),
    },
  },
  problems: [notOffered],
})

export const renewBackupCodesContract = defineContract({
  operationId: 'renewBackupCodes',
  method: 'POST',
  path: '/api/v1/me/backup-codes',
  summary: 'Make new backup codes',
  description:
    'They end every code from before. They are in the first answer only: a repeat under the same key says that they were made, with `backupCodes: null`. Somebody who never saw them asks for new ones.',
  tag: 'Recovery',
  auth: 'session',
  permission: null,
  stepUp: 'backup_codes:renew',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 10, windowSeconds: 600 },
  request: {},
  responses: {
    201: {
      description: 'The new codes.',
      body: z.object({
        backupCodes: newCodesSchema.nullable().meta({
          description: 'The codes. Null on a repeat of the request.',
        }),
      }),
    },
  },
  problems: [
    notOffered,
    {
      status: 409,
      code: RECOVERY_ERROR_CODES.no_authenticator,
      description: 'The caller has no authenticator app to back up.',
    },
  ],
})

export const startOtherAuthenticatorContract = defineContract({
  operationId: 'startOtherAuthenticator',
  method: 'POST',
  path: '/api/v1/me/authenticator/other',
  summary: 'Start setting up another authenticator app',
  description: `For a session that began with a backup code at most ${NEW_APP_MINUTES} minutes ago, and for no other. The app the account has goes on working until the new one gave its first code.`,
  tag: 'Recovery',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 20, windowSeconds: 600 },
  request: {},
  responses: {
    200: {
      description: 'What the new app takes.',
      body: z.object({
        uri: z.string().meta({
          description: 'The otpauth:// address, for a QR code.',
        }),
        manualKey: z.string().meta({
          description: 'The same secret, to type into the app by hand.',
        }),
      }),
    },
  },
  problems: [
    notOffered,
    {
      status: 409,
      code: RECOVERY_ERROR_CODES.not_recovered,
      description:
        'This session did not begin with a backup code, or that is too long ago.',
    },
  ],
})

export const confirmAuthenticatorContract = defineContract({
  operationId: 'confirmAuthenticator',
  method: 'POST',
  path: '/api/v1/me/authenticator/confirm',
  summary: 'Turn an authenticator app on with its first code',
  description:
    'For the first app of an account and for one that takes the place of a lost one. The second ends the old app, the old backup codes, every passkey and every other session, and nothing leaves the account for a day. After staff took a second factor away, the next app counts as the second kind too.',
  tag: 'Recovery',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 20, windowSeconds: 600 },
  request: { body: z.object({ code: codeSchema }) },
  responses: {
    200: {
      description: 'The app is on.',
      body: z.object({
        backupCodes: newCodesSchema,
        nothingLeavesUntil: z.iso.datetime().nullable().meta({
          description: 'Null for an app that takes the place of no other.',
        }),
      }),
    },
  },
  problems: [
    notOffered,
    codeWrong,
    {
      status: 409,
      code: RECOVERY_ERROR_CODES.setup_not_started,
      description: 'No setup is under way. Start again.',
    },
    {
      status: 409,
      code: RECOVERY_ERROR_CODES.already_on,
      description:
        'No setup is under way, and the app of the caller is on. So it is after a first code whose answer got lost, with the backup codes in it: `renewBackupCodes` makes new ones.',
    },
  ],
})
