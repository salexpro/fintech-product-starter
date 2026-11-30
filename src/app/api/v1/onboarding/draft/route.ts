import { toDraftAnswers } from '~domain/onboarding/answers'
import { requireCustomer } from '~server/customers/require'
import type { Tx } from '~server/db/client'
import { saveOnboardingDraftContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { saveDraft } from '~server/onboarding/customer'
import { onboardingViewIn } from '~server/onboarding/view'

export const PUT = defineRoute(saveOnboardingDraftContract)(async ({
  session,
  body,
  db,
  audit,
  requestId,
  now,
}) => {
  // A write route always runs in a transaction
  const tx = db as Tx
  const customer = await requireCustomer(tx, session)
  await saveDraft(tx, {
    customer,
    answers: toDraftAnswers(body),
    actor: { type: 'user', id: session.user.id },
    audit,
    requestId,
    now,
  })
  return { status: 200, body: await onboardingViewIn(tx, customer) }
})
