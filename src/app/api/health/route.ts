import { sql } from 'drizzle-orm'

import { API_ERROR_CODES } from '~lib/api/problem'
import { getHealthContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { isLedgerReachable } from '~server/ledger/reachable'

export const GET = defineRoute(getHealthContract)(async (input) => {
  // `input.db` is read only past this line. Without a database even
  // asking for the client is an error, and a deployment that has none
  // is healthy.
  if (!input.databaseConfigured) {
    return { status: 200, body: { status: 'ok', database: 'not_configured' } }
  }
  try {
    await input.db.execute(sql`select 1`)
  } catch {
    throw new ApiProblem({
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      detail: 'The database cannot be reached.',
      retryAfterSeconds: 5,
    })
  }
  const isLedgerThere = await isLedgerReachable()
  if (isLedgerThere === false) {
    throw new ApiProblem({
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      detail: 'The ledger cannot be reached.',
      retryAfterSeconds: 5,
      ledger: 'unreachable',
    })
  }
  return {
    status: 200,
    body: {
      status: 'ok',
      database: 'ok',
      ...(isLedgerThere && { ledger: 'ok' as const }),
    },
  }
})
