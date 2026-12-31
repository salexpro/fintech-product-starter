import { HydrationBoundary } from '@tanstack/react-query'
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpFromLine,
  ChartLine,
  Repeat,
} from 'lucide-react'

import { Button, cn, Typography } from '@acme/ui'
import { LATEST } from '~components/activity/latest'
import { LatestActivity } from '~components/activity/LatestActivity'
import { AppLink as Link } from '~components/app/AppLink'
import { PageHeader } from '~components/app/PageHeader'
import { HoldingsCard } from '~components/balances/HoldingsCard'
import { FIRST_RANGE } from '~components/balances/total-chart'
import { TotalCard } from '~components/balances/TotalCard'
import { SetupCard } from '~components/onboarding/SetupCard'
import { NoCustomerAccount } from '~components/transfers/TransferPageParts'
import { getMeta } from '~lib/metadata'
import { businessStatusOfCustomer } from '~server/business/view'
import { getDb } from '~server/db/client'
import { getRouteRuntime } from '~server/http/runtime'
import { onboardingStatusOfCustomer } from '~server/onboarding/view'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'
import { homeState } from '~server/pages/home'

export const metadata = getMeta({
  title: 'Home',
  path: '/app',
  noIndex: true,
})

const ACTIONS = [
  { href: '/app/deposit', label: 'Deposit', icon: ArrowDownToLine },
  { href: '/app/withdraw', label: 'Withdraw', icon: ArrowUpFromLine },
  { href: '/app/convert', label: 'Convert', icon: Repeat },
  { href: '/app/trade', label: 'Trade', icon: ChartLine },
] as const

/**
 * The four things to do with money, one of them in the brand colour. On
 * a phone they are four tiles, each as wide as a thumb needs.
 */
function Actions({
  isOpen,
  className,
}: {
  /** Whether money can move. Until then the next step is in the setup card. */
  isOpen: boolean
  className?: string
}) {
  return (
    <div className={cn('grid grid-cols-4 gap-2 sm:flex', className)}>
      {ACTIONS.map(({ href, label, icon: Icon }, index) => (
        <Button
          key={href}
          asChild
          variant={isOpen && index === 0 ? 'primary' : 'outline'}
          className="max-sm:h-16 max-sm:flex-col max-sm:gap-2 max-sm:px-1 max-sm:text-caption max-sm:font-medium max-sm:[&_svg]:size-5"
        >
          <Link href={href} inMenu>
            <Icon aria-hidden />
            {label}
          </Link>
        </Button>
      ))}
    </div>
  )
}

export default async function HomePage() {
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  const { user } = access.session
  const hello = `Hello, ${user.name.split(' ')[0]}`
  // Staff sign in here too, and have no customer record and no balances
  const customer = await getPageCustomer(user.id)
  if (!customer) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title={hello} />
        <NoCustomerAccount
          description="Balances belong to customers."
          action={
            access.permissions.includes('ops:console:access') && (
              <Button asChild variant="outline" size="sm">
                <Link href="/ops">
                  Go to the ops console
                  <ArrowRight aria-hidden />
                </Link>
              </Button>
            )
          }
        />
      </div>
    )
  }

  // Until the identity checks pass, the next step is to finish them
  const setup = customer.verifiedAt
    ? null
    : customer.kind === 'business'
      ? await businessStatusOfCustomer(getDb(), customer)
      : await onboardingStatusOfCustomer(getDb(), customer)
  const state = await homeState(getDb(), customer.id, {
    range: FIRST_RANGE,
    latest: LATEST,
    now: getRouteRuntime().now(),
  })

  return (
    <HydrationBoundary state={state}>
      <div className="grid grid-cols-1 gap-4 sm:gap-6">
        <div className="contents sm:flex sm:items-center sm:justify-between sm:gap-4">
          {/* As high as the title of every other page (PageHeader) */}
          <Typography
            variant="h2"
            as="h1"
            className="flex min-h-10 items-center max-sm:mb-2"
          >
            {hello}
          </Typography>
          {/* On a phone the total comes first, and what to do after it */}
          <Actions isOpen={!setup} className="max-sm:order-1" />
        </div>
        {setup && <SetupCard status={setup} kind={customer.kind} />}
        <TotalCard />
        <div className="grid grid-cols-1 gap-4 max-sm:order-2 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_24.5rem]">
          <HoldingsCard />
          <LatestActivity />
        </div>
      </div>
    </HydrationBoundary>
  )
}
