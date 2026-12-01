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

/** Where a person asks about an account they had, as the failure cards do. */
const SUPPORT_HREF = 'mailto:support@example.org'

/**
 * For a sign-in with no access to a customer account. It is worded for
 * both people it is shown to: a member of staff, who signs in here too
 * and never had one, and a person whose customer role was taken away,
 * who did, and whose money is still theirs.
 */
export function NoCustomerAccount({
  description = 'Deposits and withdrawals belong to customers.',
  more,
  action,
}: {
  /** What on this page belongs to customers, in one sentence. */
  description?: string
  /** A sentence after the one about support. */
  more?: string
  /** A button or link under the text. */
  action?: ReactNode
} = {}) {
  return (
    <Card>
      <EmptyState
        icon={<UserRound />}
        title="This sign-in has no access to a customer account"
        description={
          <>
            {description} If you had a customer account,{' '}
            <a
              href={SUPPORT_HREF}
              className="text-brand-fg underline underline-offset-4 hover:no-underline"
            >
              ask support
            </a>
            .{more && ` ${more}`}
          </>
        }
        action={action}
      />
    </Card>
  )
}

/**
 * Said wherever a person could think the money is real. The demo runs
 * on mock providers (ADR 0011). Where a form also sends ACUSD to an
 * address, it says that the network for it is a mock too.
 */
export function DemoMoneyNote({
  sendsToAddresses = false,
}: {
  sendsToAddresses?: boolean
}) {
  return (
    <p className="text-caption text-fg-subtle">
      {sendsToAddresses
        ? 'This is a demo. The bank and the network that carries ACUSD to an address are mocks, and no real money moves.'
        : 'This is a demo. The bank is a mock and no real money moves.'}
    </p>
  )
}
