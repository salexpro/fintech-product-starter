import Link from 'next/link'
import { redirect } from 'next/navigation'

import { Card, CardDescription, CardHeader, Typography } from '@acme/ui'
import { AreaNotice } from '~components/app/AreaNotice'
import { SignInForm } from '~components/auth/SignInForm'
import { safeNextPath } from '~lib/auth/paths'
import { getMeta } from '~lib/metadata'
import { DEMO_PATH } from '~lib/auth/paths'
import { siteConfig } from '~lib/site'
import { demoMode } from '~server/demo/mode'
import { serverEnv } from '~server/env'
import { getPageAccess } from '~server/pages/access'

export const metadata = getMeta({
  title: 'Sign in',
  path: '/sign-in',
  noIndex: true,
})

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>
}) {
  const { next } = await searchParams
  const destination = safeNextPath(Array.isArray(next) ? next[0] : next)

  const access = await getPageAccess()
  if (access.status === 'ready') redirect(destination)
  if (access.status === 'not_configured' || access.status === 'unavailable') {
    return <AreaNotice kind={access.status} />
  }

  return (
    <Card padding="md" className="gap-6">
      <CardHeader>
        <Typography variant="h3" as="h1">
          Sign in to {siteConfig.brand}
        </Typography>
        <CardDescription>
          Use your email and password. If you have an authenticator app set up,
          we ask for its code next.
        </CardDescription>
      </CardHeader>
      {demoMode() && (
        <p className="rounded-control bg-info-10 px-3 py-2 text-body-sm text-info-100">
          This is the demo. The demo people are signed in from{' '}
          <Link
            href={DEMO_PATH}
            className="font-medium underline underline-offset-4 hover:no-underline"
          >
            the demo page
          </Link>
          , not with a password here.
        </p>
      )}
      <SignInForm next={destination} />
      {serverEnv().NODE_ENV !== 'production' && (
        <p className="border-t border-border pt-4 text-caption text-fg-subtle">
          Local development: <code className="font-mono">pnpm db:seed</code>{' '}
          adds five demo users and prints how to sign in as each.
        </p>
      )}
    </Card>
  )
}
