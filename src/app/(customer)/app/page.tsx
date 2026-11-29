import Link from 'next/link'
import { ArrowRight, ShieldAlert, ShieldCheck } from 'lucide-react'

import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  InfoList,
  InfoRow,
  Typography,
} from '@acme/ui'
import { ROLE_LABELS } from '~domain/authz/roles'
import { getMeta } from '~lib/metadata'
import { getPageAccess } from '~server/pages/access'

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

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Typography variant="h2" as="h1">
          Hello, {firstName}
        </Typography>
        <Typography tone="muted">
          You are signed in. Balances, transfers and orders arrive with the next
          version. What works today is your account and its security.
        </Typography>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle as="h2">Your account</CardTitle>
            <CardDescription>What the server knows about you.</CardDescription>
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
  )
}
