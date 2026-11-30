import 'server-only'

import type { RouteContract } from '../contract'
import {
  runCronDailyContract,
  runCronDailyGetContract,
  runCronTickContract,
} from './cron'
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

export * from './cron'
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
  listUsersContract,
  assignRolesContract,
  runCronTickContract,
  runCronDailyContract,
  runCronDailyGetContract,
]
