import 'server-only'

import { sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import { customers } from '~server/db/schema'

/**
 * The condition "this record's customer is not the person asking", for
 * a query on a table with a customer id. A member of staff can be a
 * customer too. Their own records do not exist to them in the ops
 * console: not in a list, not in a count of the home, not by id and
 * not for an action, so a colleague's note about their money never
 * reaches them.
 */
export function notOwnedBy(
  viewerId: string,
  customerIdColumn: AnyPgColumn
): SQL {
  return sql`not exists (
    select 1 from ${customers}
     where ${customers.id} = ${customerIdColumn}
       and ${customers.userId} = ${viewerId}
  )`
}
