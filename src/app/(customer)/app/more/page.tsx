import {
  Building2,
  ChevronRight,
  ReceiptText,
  ShieldCheck,
  Wrench,
} from 'lucide-react'

import { Avatar, Card, Typography } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { SignOutButton } from '~components/app/SignOutButton'
import { DEMO_PATH } from '~lib/auth/paths'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({
  title: 'More',
  path: '/app/more',
  noIndex: true,
})

/**
 * The last tab of a phone: what the header of a wide screen has and the
 * tab bar has no room for.
 */
export default async function MorePage() {
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  const { user } = access.session
  const customer = await getPageCustomer(user.id)
  const places = [
    { href: '/app/orders', label: 'Orders', icon: ReceiptText },
    { href: '/app/settings/security', label: 'Security', icon: ShieldCheck },
    ...(customer?.kind === 'business'
      ? [{ href: '/app/business', label: 'Your business', icon: Building2 }]
      : []),
    ...(access.permissions.includes('ops:console:access')
      ? [{ href: '/ops', label: 'Ops console', icon: Wrench }]
      : []),
  ]

  return (
    <div className="flex max-w-xl flex-col gap-6">
      <Typography variant="h2" as="h1">
        More
      </Typography>
      <div className="flex items-center gap-3">
        <Avatar name={user.name} size="lg" aria-hidden />
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-label text-fg">{user.name}</p>
          <p className="truncate text-body-sm text-fg-muted">{user.email}</p>
        </div>
      </div>
      <Card padding="none" className="overflow-hidden">
        <ul>
          {places.map(({ href, label, icon: Icon }) => (
            <li key={href} className="border-t border-border first:border-t-0">
              <Link
                href={href}
                className="flex min-h-14 items-center gap-3 px-4 text-label text-fg outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              >
                <Icon aria-hidden className="size-5 text-fg-muted" />
                <span className="flex-1">{label}</span>
                <ChevronRight aria-hidden className="size-4 text-fg-subtle" />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
      <SignOutButton
        variant="outline"
        to={demoMode() ? DEMO_PATH : undefined}
      />
    </div>
  )
}
