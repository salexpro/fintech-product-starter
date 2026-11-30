import Link from 'next/link'
import { ArrowRight, ShieldAlert, ShieldCheck, UserRound } from 'lucide-react'

import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  InfoList,
  InfoRow,
  Typography,
} from '@acme/ui'
import { BalancesCard } from '~components/balances/BalancesCard'
import { SetupCard } from '~components/onboarding/SetupCard'
import { ROLE_LABELS } from '~domain/authz/roles'
import { getMeta } from '~lib/metadata'
import { getDb } from '~server/db/client'
import { onboardingStatusOfCustomer } from '~server/onboarding/view'
import { getPageAccess } from '~server/pages/access'
import { getPageCustomer } from '~server/pages/customer'

export const metadata = getMeta({
  title: 'Overview',
  path: '/app',
  noIndex: true,
})

export default async function OverviewPage() {
  const access = await getPageAccess()
  // The layout has already turned everyone else away
  if (access.status !== 'ready') return null
  const { user } = access.session
  const firstName = user.name.split(' ')[0]
  // Staff sign in here too, and have no customer record and no balances
  const customer = await getPageCustomer(user.id)
  const opsAccess = access.permissions.includes('ops:console:access')
  // Until the identity checks pass, the next step is to finish them
  const setup =
    customer && !customer.verifiedAt
      ? await onboardingStatusOfCustomer(getDb(), customer)
      : null

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Hello, {firstName}
        </Typography>
        <Typography tone="muted">
          {customer
            ? 'What you hold, your account and its security.'
            : 'Your account and its security.'}
        </Typography>
      </div>

      <div className="flex flex-col gap-4">
        {setup && <SetupCard status={setup} />}
        {customer ? (
          <BalancesCard />
        ) : (
          <Card>
            <EmptyState
              icon={<UserRound />}
              title="This sign-in has no customer account"
              description="Balances belong to customers, so there are none to show here. Your account and its security are below."
              action={
                opsAccess && (
                  <Button asChild variant="outline" size="sm">
                    <Link href="/ops">
                      Go to the ops console
                      <ArrowRight aria-hidden />
                    </Link>
                  </Button>
                )
              }
            />
          </Card>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle as="h2">Your account</CardTitle>
              <CardDescription>
                What the server knows about you.
              </CardDescription>
            </CardHeader>
            <InfoList>
              <InfoRow label="Name" value={user.name} />
              <InfoRow label="Email" value={user.email} />
              <InfoRow
                label="Roles"
                value={
                  access.roles.length > 0 ? (
                    <span className="flex flex-wrap justify-end gap-1">
                      {access.roles.map((role) => (
                        <Badge key={role} tone="brand" size="sm">
                          {ROLE_LABELS[role]}
                        </Badge>
                      ))}
                    </span>
                  ) : (
                    'None'
                  )
                }
              />
            </InfoList>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <CardTitle as="h2">Second factor</CardTitle>
                {user.twoFactorEnabled ? (
                  <Badge tone="success">
                    <ShieldCheck aria-hidden />
                    On
                  </Badge>
                ) : (
                  <Badge tone="warning">
                    <ShieldAlert aria-hidden />
                    Off
                  </Badge>
                )}
              </div>
              <CardDescription>
                {user.twoFactorEnabled
                  ? 'Your authenticator app is asked for at sign-in and before sensitive actions.'
                  : 'Set up an authenticator app. Sensitive actions, such as signing out your other sessions, need a code from it.'}
              </CardDescription>
            </CardHeader>
            <Button asChild variant="outline" className="mt-auto self-start">
              <Link href="/app/settings/security">
                Security settings
                <ArrowRight aria-hidden />
              </Link>
            </Button>
          </Card>
        </div>
      </div>
    </div>
  )
}
