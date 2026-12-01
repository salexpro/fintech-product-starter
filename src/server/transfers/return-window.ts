import 'server-only'

import {
  BANK_RETURN_WINDOW_HOURS,
  DEMO_BANK_RETURN_WINDOW_HOURS,
} from '~domain/transfers/schedule'
import type { TransferRail } from '~domain/transfers/transfer'
import { serverEnv, type ServerEnv } from '~server/env'
import { MOCK_ADAPTER } from '~server/providers/kinds'

/**
 * How long a settled bank transfer is watched for a return, in hours.
 * BANK_RETURN_WINDOW_HOURS when it is set. Unset, 60 days for a real
 * bank, and an hour with the mock bank, which sends its late returns
 * within a minute.
 */
export function bankReturnWindowHours(env: ServerEnv = serverEnv()): number {
  if (env.BANK_RETURN_WINDOW_HOURS !== undefined) {
    return env.BANK_RETURN_WINDOW_HOURS
  }
  const adapter: string = env.RAILS_PROVIDER
  return adapter === MOCK_ADAPTER
    ? DEMO_BANK_RETURN_WINDOW_HOURS
    : BANK_RETURN_WINDOW_HOURS
}

/**
 * The return window of a rail, in seconds. A bank can send a transfer
 * back after it settled. A send on chain that the network confirmed is
 * final, so it has none.
 */
export function returnWindowSeconds(
  rail: TransferRail,
  env: ServerEnv = serverEnv()
): number {
  return rail === 'bank' ? bankReturnWindowHours(env) * 3600 : 0
}
