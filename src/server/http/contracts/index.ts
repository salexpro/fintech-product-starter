import 'server-only'

import type { RouteContract } from '../contract'
import { listBalancesContract } from './balances'
import {
  runCronDailyContract,
  runCronDailyGetContract,
  runCronTickContract,
} from './cron'
import {
  getHoldContract,
  listHoldsContract,
  rejectHoldContract,
  releaseHoldContract,
} from './holds'
import {
  getCapabilitiesContract,
  getMeContract,
  revokeOtherSessionsContract,
} from './me'
import { assignRolesContract, listUsersContract } from './ops'
import { listStepUpMethodsContract, verifyStepUpContract } from './step-up'
import {
  getHealthContract,
  getOpenApiContract,
  getVersionContract,
} from './system'

export * from './balances'
export * from './cron'
export * from './holds'
export * from './me'
export * from './ops'
export * from './step-up'
export * from './system'

/**
 * Every contract, in the order of the API reference. The OpenAPI
 * document is generated from this list, and a test checks that each
 * entry has a route file and each route file has an entry.
 */
export const contracts: readonly RouteContract[] = [
  getHealthContract,
  getVersionContract,
  getOpenApiContract,
  getMeContract,
  getCapabilitiesContract,
  revokeOtherSessionsContract,
  listStepUpMethodsContract,
  verifyStepUpContract,
  listBalancesContract,
  listUsersContract,
  assignRolesContract,
  listHoldsContract,
  getHoldContract,
  releaseHoldContract,
  rejectHoldContract,
  runCronTickContract,
  runCronDailyContract,
  runCronDailyGetContract,
]
