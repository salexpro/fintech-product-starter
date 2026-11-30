import 'server-only'

import type { RouteContract } from '../contract'
import { listBalancesContract } from './balances'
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
import {
  addDestinationContract,
  createDepositContract,
  createWithdrawalContract,
  getTransferContract,
  listDestinationsContract,
  listFundingSourcesContract,
  listTransfersContract,
  removeDestinationContract,
} from './transfers'

export * from './balances'
export * from './cron'
export * from './me'
export * from './ops'
export * from './step-up'
export * from './system'
export * from './transfers'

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
  listFundingSourcesContract,
  createDepositContract,
  createWithdrawalContract,
  listTransfersContract,
  getTransferContract,
  listDestinationsContract,
  addDestinationContract,
  removeDestinationContract,
  listUsersContract,
  assignRolesContract,
  runCronTickContract,
  runCronDailyContract,
  runCronDailyGetContract,
]
