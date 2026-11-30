import 'server-only'

import type { RouteContract } from '../contract'
import { listBalancesContract } from './balances'
import {
  createConversionContract,
  getConversionContract,
  listConversionsContract,
} from './conversions'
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
import { getQuoteContract, listInstrumentsContract } from './market'
import {
  chooseSandboxOutcomeContract,
  decideKycApplicationContract,
  getKycApplicationContract,
  getOnboardingContract,
  listKycReviewQueueContract,
  saveOnboardingDraftContract,
  submitOnboardingContract,
} from './onboarding'
import { assignRolesContract, listUsersContract } from './ops'
import {
  cancelOrderContract,
  getOrderContract,
  listOrdersContract,
  placeOrderContract,
} from './orders'
import { listStepUpMethodsContract, verifyStepUpContract } from './step-up'
import {
  getHealthContract,
  getOpenApiContract,
  getVersionContract,
} from './system'

export * from './balances'
export * from './conversions'
export * from './cron'
export * from './holds'
export * from './market'
export * from './me'
export * from './onboarding'
export * from './ops'
export * from './orders'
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
  getOnboardingContract,
  saveOnboardingDraftContract,
  submitOnboardingContract,
  chooseSandboxOutcomeContract,
  listInstrumentsContract,
  getQuoteContract,
  placeOrderContract,
  listOrdersContract,
  getOrderContract,
  cancelOrderContract,
  createConversionContract,
  listConversionsContract,
  getConversionContract,
  listUsersContract,
  assignRolesContract,
  listKycReviewQueueContract,
  getKycApplicationContract,
  decideKycApplicationContract,
  listHoldsContract,
  getHoldContract,
  releaseHoldContract,
  rejectHoldContract,
  runCronTickContract,
  runCronDailyContract,
  runCronDailyGetContract,
]
