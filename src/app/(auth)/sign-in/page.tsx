import { redirect } from 'next/navigation'

import { AreaNotice } from '~components/app/AreaNotice'
import { NoPasswordsInDemo } from '~components/auth/AuthCard'
import { SignInForm } from '~components/auth/SignInForm'
import { safeNextPath } from '~lib/auth/paths'
import { getMeta } from '~lib/metadata'
import { demoMode } from '~server/demo/mode'
import { serverEnv } from '~server/env'
import { getRouteRuntime } from '~server/http/runtime'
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

  // Nobody in the demo signs in with a password: the demo people are
  // picked on the demo page, and the form's endpoint is not served
  if (demoMode()) return <NoPasswordsInDemo />

  return (
    <SignInForm
      next={destination}
      recoveryHoldHours={getRouteRuntime().recoveryHoldHours}
      footer={
        serverEnv().NODE_ENV !== 'production' && (
          <p className="border-t border-border pt-4 text-caption text-fg-subtle">
            Local development: <code className="font-mono">pnpm db:seed</code>{' '}
            adds seven demo users and prints how to sign in as each.
          </p>
        )
      }
    />
  )
}
