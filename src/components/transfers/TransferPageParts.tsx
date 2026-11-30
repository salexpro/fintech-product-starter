import Link from 'next/link'
import { ArrowLeft, UserRound } from 'lucide-react'
import type { ReactNode } from 'react'

import { Button, Card, EmptyState, Typography } from '@acme/ui'

/** The heading of a transfers page, with a way back to the list. */
export function TransferPageHeader({
  title,
  description,
  back = true,
  actions,
}: {
  title: string
  description: string
  back?: boolean
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-3">
      {back && (
        <Button asChild variant="ghost" size="sm" className="-ml-2 self-start">
          <Link href="/app/transfers">
            <ArrowLeft aria-hidden />
            Transfers
          </Link>
        </Button>
      )}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Typography variant="h2" as="h1">
            {title}
          </Typography>
          <Typography tone="muted">{description}</Typography>
        </div>
        {actions}
      </div>
    </div>
  )
}

/** For a member of staff, who signs in here too and has no money to move. */
export function NoCustomerAccount() {
  return (
    <Card>
      <EmptyState
        icon={<UserRound />}
        title="This sign-in has no customer account"
        description="Deposits and withdrawals belong to customers, so there is nothing to show here."
      />
    </Card>
  )
}

/**
 * Said wherever a person could think the money is real. The demo runs
 * on mock providers (ADR 0011).
 */
export function DemoMoneyNote() {
  return (
    <p className="text-caption text-fg-subtle">
      This is a demo. The bank is a mock and no real money moves.
    </p>
  )
}
