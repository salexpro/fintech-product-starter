import Link from 'next/link'
import type { ReactNode } from 'react'

import { Button, Card, CardDescription, CardHeader, Typography } from '@acme/ui'
import { DEMO_PATH } from '~lib/auth/paths'

/** One step of signing in, on the page of its own that it has. */
export function AuthCard({
  title,
  description,
  children,
}: {
  title: string
  description?: ReactNode
  children: ReactNode
}) {
  return (
    <Card padding="md" className="gap-6">
      <CardHeader>
        <Typography variant="h3" as="h1">
          {title}
        </Typography>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      {children}
    </Card>
  )
}

/**
 * In place of every form that has to do with a password in demo mode. The
 * demo people are picked on the demo page, and no endpoint of these forms is
 * served.
 */
export function NoPasswordsInDemo() {
  return (
    <AuthCard
      title="Sign in to the demo"
      description="In the demo nobody signs in with a password. Pick a person on the demo page, or start as a new customer there."
    >
      <Button asChild fullWidth>
        <Link href={DEMO_PATH}>Go to the demo page</Link>
      </Button>
    </AuthCard>
  )
}
