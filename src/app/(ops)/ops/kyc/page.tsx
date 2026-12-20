import { Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { DemoQueueNote } from '~components/demo/DemoQueueNote'
import { KycQueue } from '~components/ops/kyc/KycQueue'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Identity reviews',
  path: '/ops/kyc',
  noIndex: true,
})

export default async function IdentityReviewsPage() {
  const access = await getPageAccess()
  if (access.status !== 'ready') return null
  // Opening the console is one permission, reading reviews is another
  if (!access.permissions.includes('ops:kyc:read')) {
    return <AreaNotice kind="no_permission" />
  }
  const canDecide = access.permissions.includes('ops:kyc:decide')

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Identity reviews
        </Typography>
        <Typography tone="muted">
          {canDecide
            ? 'Identity checks the provider could not decide. Each one waits until someone approves or rejects it, and the customer cannot move money until then.'
            : 'Identity checks the provider could not decide, and what was decided. Your role can read them and cannot decide them.'}
        </Typography>
      </div>
      <DemoQueueNote queue="identity" />
      <KycQueue />
    </div>
  )
}
