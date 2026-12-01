import { OpsPlaceholder } from '~components/ops/OpsPlaceholder'
import { getMeta } from '~lib/metadata'

export const metadata = getMeta({
  title: 'Identity reviews',
  path: '/ops/kyc',
  noIndex: true,
})

// A placeholder until this screen is built. Replace the whole page.
export default function IdentityReviewsPage() {
  return <OpsPlaceholder title="Identity reviews" permission="ops:kyc:read" />
}
