import { shortenId, type DataTableLinkProps } from '@acme/ui'
import { AppLink as Link } from '~components/app/AppLink'

import { formatTime, waitedSince } from './format'

/** The parts the lists of the console share. */

/** A row link that moves on the client, as the app's other links do. */
export function RowLink({ href, children, ...props }: DataTableLinkProps) {
  return (
    <Link href={href} {...props}>
      {children}
    </Link>
  )
}

/** The page of a customer. */
export const customerHref = (customerId: string) =>
  `/ops/customers/${customerId}`

/**
 * Whose record a row is, by name, with the customer's id in the title. It
 * leads to the page of the customer, which every staff role may open.
 *
 * A name is personal data. A list has one only where its permission also
 * opens the page of a record, which names the customer (customerNames in
 * src/server/ops/people.ts).
 */
export function CustomerName({
  id,
  name,
}: {
  id: string
  name: string | null
}) {
  return (
    <Link
      href={customerHref(id)}
      title={id}
      className="rounded-control underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      {name ?? <code>{shortenId(id)}</code>}
    </Link>
  )
}

/** How long something has waited, with the moment it began in the title. */
export function Waited({ since }: { since: string }) {
  return (
    <time dateTime={since} title={formatTime(since)}>
      {waitedSince(since, new Date())}
    </time>
  )
}
