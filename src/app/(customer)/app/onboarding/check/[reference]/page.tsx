import { notFound } from 'next/navigation'

import { Card, Typography } from '@acme/ui'
import { SandboxCheck } from '~components/onboarding/SandboxCheck'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'
import { kycSandbox } from '~server/providers/kyc'

export const metadata = getMeta({
  title: 'Identity check',
  path: '/app/onboarding/check',
  noIndex: true,
})

/**
 * The mock provider's hosted check. With a real provider the person
 * goes to the provider's own page instead, and this one is not there.
 */
export default async function SandboxCheckPage({
  params,
}: {
  params: Promise<{ reference: string }>
}) {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  const { reference } = await params
  const customer = await getPageCustomer(access.session.user.id)
  const sandbox = kycSandbox()
  if (!customer || !sandbox) notFound()
  // Someone else's check is not there, as far as this person knows
  const now = new Date()
  const check = await sandbox.read(reference, now)
  if (!check || check.customerId !== customer.id) notFound()

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Identity check
        </Typography>
        <Typography tone="muted">
          A real provider would ask for a photo of a document and a selfie here.
        </Typography>
      </div>
      <Card>
        <SandboxCheck
          reference={check.reference}
          phase={check.phase}
          outcome={check.outcome}
          resultAt={check.resultAt?.toISOString() ?? null}
          resultReady={check.resultAt !== null && check.resultAt <= now}
        />
      </Card>
    </div>
  )
}
