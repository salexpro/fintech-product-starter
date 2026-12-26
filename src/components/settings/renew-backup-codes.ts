import { api } from '~lib/api/client'
import type { IdempotencyKeys } from '~lib/api/idempotency'
import { sendWrite } from '~lib/api/write'
import { verifiedBy, type StepUpUi } from '~lib/auth/step-up-ui'
import { stepUpScopeFor } from '~lib/auth/with-step-up'

export const BACKUP_CODES_ROUTE = '/api/v1/me/backup-codes'

/** It says nothing, so it is the same request each time. */
export type RenewRequest = Record<string, never>

/**
 * Makes new backup codes for a fresh code of the app. The prompt of the page
 * asks for that one, unless `ui` has it already (typedCode).
 */
export const renewBackupCodes = (
  keys: IdempotencyKeys<RenewRequest>,
  ui?: StepUpUi
) =>
  sendWrite({
    keys,
    request: {},
    scope: stepUpScopeFor(BACKUP_CODES_ROUTE, 'post'),
    ui,
    send: async (header) => {
      const { data } = await api.POST(BACKUP_CODES_ROUTE, {
        params: { header },
      })
      return data
    },
  })

/**
 * In place of the prompt of the page, for a code that was typed on the form
 * itself. The pages of the sign-in have no prompt, and somebody who sets up a
 * new app is on one of them.
 */
export const typedCode = (code: string): StepUpUi => ({
  async prompt({ scope, request }) {
    const { data } = await api.POST('/api/v1/step-up/verify', {
      body: { scope, request, method: 'totp', code },
    })
    if (!data) throw new Error('No answer')
    return verifiedBy(scope, data)
  },
})
