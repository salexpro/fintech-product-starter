import type { ReactNode } from 'react'

import { cn } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'
import { When } from '~components/app/When'

export interface MovementRowProps {
  /** The page of the record. */
  href: string
  /** A MovementIcon, or the mark of the share it is about. */
  icon: ReactNode
  /** What happened: "Deposit", "Bought 2 ACME". */
  title: ReactNode
  /** With what or whom: the account, the address, the company. */
  detail: ReactNode
  /** The same in fewer words, for a phone. */
  shortDetail?: ReactNode
  /** When it was asked for, as an ISO string. */
  at: string
  /** With its sign: what came in and what went out. */
  amount: ReactNode
  /** Where it stands, as a pill. */
  status: ReactNode
  className?: string
}

/**
 * One line of every list of movements: transfers, orders, conversions.
 *
 * On a wide screen it has four columns, and the dates, the pills and the
 * amounts of all lines stand under each other. On a phone there are two:
 * the date joins the detail, and the pill stands under the amount.
 * Nothing wraps. What is too long is cut, and its page has it in full.
 */
export function MovementRow({
  href,
  icon,
  title,
  detail,
  shortDetail = detail,
  at,
  amount,
  status,
  className,
}: MovementRowProps) {
  return (
    <Link
      href={href}
      className={cn(
        'grid h-17 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 px-4 outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
        'sm:h-16 sm:grid-cols-[minmax(0,1fr)_9rem_7rem_9rem] sm:gap-x-6 sm:px-6',
        className
      )}
    >
      <span className="flex min-w-0 items-center gap-3">
        {icon}
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-label text-fg">{title}</span>
          <span className="flex min-w-0 text-caption text-fg-muted">
            <span className="truncate max-sm:hidden">{detail}</span>
            <span className="truncate sm:hidden">{shortDetail}</span>
            <span className="shrink-0 sm:hidden">
              &nbsp;· <When at={at} />
            </span>
          </span>
        </span>
      </span>
      <span className="text-body-sm whitespace-nowrap text-fg-muted max-sm:hidden">
        <When at={at} withTime />
      </span>
      <span className="flex max-sm:hidden">{status}</span>
      <span className="flex flex-col items-end gap-1 text-label text-fg">
        {amount}
        <span className="flex sm:hidden">{status}</span>
      </span>
    </Link>
  )
}
