import 'server-only'

import { cache } from 'react'

import { customerOfUser, type Customer } from '~server/customers/customers'
import { getDb } from '~server/db/client'

/**
 * The customer record of a signed-in user, for the page being
 * rendered, or null for a user who has none, such as a member of
 * staff. A page asks after getPageAccess said `ready`, so the database
 * is there. `cache` gives a layout and its page one answer per request.
 */
export const getPageCustomer = cache(
  (userId: string): Promise<Customer | null> => customerOfUser(getDb(), userId)
)
