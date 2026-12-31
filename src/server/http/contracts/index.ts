import 'server-only'

import type { RouteContract } from '../contract'
import { listBalancesContract } from './balances'
import {
  decideKybApplicationContract,
  getBusinessContract,
  getKybApplicationContract,
  listKybApplicationsContract,
  saveBusinessDraftContract,
  submitBusinessContract,
} from './business'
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
  continueAsDemoVisitorContract,
  getDemoAuthenticatorContract,
  getDemoTourContract,
  signInAsPersonaContract,
  startDemoAuthenticatorSetupContract,
  startDemoVisitorContract,
} from './demo'
import {
  runCronDemoResetContract,
  runCronDemoResetGetContract,
} from './demo-reset'
import {
  getHoldContract,
  listHoldsContract,
  rejectHoldContract,
  releaseHoldContract,
} from './holds'
import {
  changeCustomerLevelContract,
  getCustomerLimitsContract,
  getLimitsContract,
} from './limits'
import {
  getCapabilitiesContract,
  getMeContract,
  revokeOtherSessionsContract,
} from './me'
import {
  getPriceHistoryContract,
  getQuoteContract,
  listInstrumentsContract,
} from './market'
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
  approveApprovalContract,
  declineApprovalContract,
  getApprovalContract,
  listApprovalsContract,
} from './ops-approvals'
import {
  getAlertWatchContract,
  listAlertsContract,
  takeAlertContract,
} from './ops-alerts'
import {
  freezeCustomerContract,
  getOpsCustomerContract,
  listOpsCustomersContract,
  searchOpsCustomersContract,
  unfreezeCustomerContract,
  removeSecondFactorContract,
} from './ops-customers'
import { getOpsMoneyContract, getOpsOverviewContract } from './ops-overview'
import {
  getOpsTransferContract,
  listOpsTransfersContract,
  resolveTransferContract,
} from './ops-transfers'
import {
  cancelOrderAtBrokerContract,
  getOpsConversionContract,
  getOpsOrderContract,
  listOpsConversionsContract,
  listOpsOrdersContract,
  pollConversionAgainContract,
} from './ops-orders'
import {
  getAuditEntryContract,
  getJournalContract,
  getLedgerHealthContract,
  getOutboxEventContract,
  getOutboxSummaryContract,
  listAuditEntriesContract,
  listJournalsContract,
  listOutboxEventsContract,
  listOutboxSwitchesContract,
  requeueOutboxEventContract,
  setOutboxSwitchContract,
} from './ops-system'
import {
  cancelOrderContract,
  getOrderContract,
  listOrdersContract,
  placeOrderContract,
} from './orders'
import {
  addPasskeyContract,
  listPasskeysContract,
  removePasskeyContract,
  renamePasskeyContract,
  startPasskeyEnrolmentContract,
} from './passkeys'
import {
  askForNewPasswordContract,
  confirmAuthenticatorContract,
  getBackupCodesContract,
  readPasswordLinkContract,
  renewBackupCodesContract,
  setNewPasswordContract,
  signInWithBackupCodeContract,
  startOtherAuthenticatorContract,
} from './recovery'
import { getPortfolioContract, getPortfolioHistoryContract } from './portfolio'
import {
  listStepUpMethodsContract,
  startPasskeyStepUpContract,
  verifyStepUpContract,
} from './step-up'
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
import {
  approveTravelRuleContract,
  askTravelRuleAgainContract,
  getTravelRuleContract,
  listTravelRuleContract,
  rejectTravelRuleContract,
} from './ops-travel-rule'
import {
  getPartnerTransferContract,
  listPartnerEventsContract,
  listPartnerTransfersContract,
} from './partner'
import {
  createApiKeyContract,
  createWebhookEndpointContract,
  getApiKeyContract,
  getWebhookDeliveryContract,
  getWebhookEndpointContract,
  listApiKeysContract,
  listWebhookDeliveriesContract,
  listWebhookEndpointsContract,
  revokeApiKeyContract,
  rotateApiKeyContract,
  rotateWebhookSecretContract,
  sendWebhookAgainContract,
  setWebhookEndpointStatusContract,
} from './ops-integrations'
import {
  getReconBreakContract,
  getReconStatementContract,
  listReconBreaksContract,
  listReconStatementsContract,
  resolveReconBreakContract,
} from './ops-reconciliation'

export * from './balances'
export * from './business'
export * from './conversions'
export * from './cron'
export * from './demo'
export * from './demo-reset'
export * from './holds'
export * from './limits'
export * from './market'
export * from './me'
export * from './onboarding'
export * from './ops'
export * from './ops-alerts'
export * from './ops-approvals'
export * from './ops-customers'
export * from './ops-integrations'
export * from './ops-transfers'
export * from './ops-travel-rule'
export * from './ops-orders'
export * from './ops-system'
export * from './ops-overview'
export * from './ops-reconciliation'
export * from './orders'
export * from './partner'
export * from './passkeys'
export * from './recovery'
export * from './portfolio'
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
  getLimitsContract,
  revokeOtherSessionsContract,
  listPasskeysContract,
  startPasskeyEnrolmentContract,
  addPasskeyContract,
  renamePasskeyContract,
  removePasskeyContract,
  askForNewPasswordContract,
  readPasswordLinkContract,
  setNewPasswordContract,
  signInWithBackupCodeContract,
  getBackupCodesContract,
  renewBackupCodesContract,
  startOtherAuthenticatorContract,
  confirmAuthenticatorContract,
  listStepUpMethodsContract,
  startPasskeyStepUpContract,
  verifyStepUpContract,
  listBalancesContract,
  getPortfolioContract,
  getPortfolioHistoryContract,
  getOnboardingContract,
  saveOnboardingDraftContract,
  submitOnboardingContract,
  chooseSandboxOutcomeContract,
  getBusinessContract,
  saveBusinessDraftContract,
  submitBusinessContract,
  listInstrumentsContract,
  getQuoteContract,
  getPriceHistoryContract,
  placeOrderContract,
  listOrdersContract,
  getOrderContract,
  cancelOrderContract,
  createConversionContract,
  listConversionsContract,
  getConversionContract,
  listFundingSourcesContract,
  createDepositContract,
  createWithdrawalContract,
  listTransfersContract,
  getTransferContract,
  listDestinationsContract,
  addDestinationContract,
  removeDestinationContract,
  getOpsOverviewContract,
  getOpsMoneyContract,
  listUsersContract,
  assignRolesContract,
  getCustomerLimitsContract,
  changeCustomerLevelContract,
  listKycReviewQueueContract,
  getKycApplicationContract,
  decideKycApplicationContract,
  listKybApplicationsContract,
  getKybApplicationContract,
  decideKybApplicationContract,
  listHoldsContract,
  getHoldContract,
  releaseHoldContract,
  rejectHoldContract,
  listTravelRuleContract,
  getTravelRuleContract,
  approveTravelRuleContract,
  rejectTravelRuleContract,
  askTravelRuleAgainContract,
  listOpsTransfersContract,
  getOpsTransferContract,
  resolveTransferContract,
  listOpsOrdersContract,
  getOpsOrderContract,
  cancelOrderAtBrokerContract,
  listOpsConversionsContract,
  getOpsConversionContract,
  pollConversionAgainContract,
  listOpsCustomersContract,
  searchOpsCustomersContract,
  getOpsCustomerContract,
  freezeCustomerContract,
  unfreezeCustomerContract,
  removeSecondFactorContract,
  listReconStatementsContract,
  getReconStatementContract,
  listReconBreaksContract,
  getReconBreakContract,
  resolveReconBreakContract,
  listApprovalsContract,
  getApprovalContract,
  approveApprovalContract,
  declineApprovalContract,
  listAlertsContract,
  getAlertWatchContract,
  takeAlertContract,
  getOutboxSummaryContract,
  listOutboxEventsContract,
  getOutboxEventContract,
  requeueOutboxEventContract,
  listOutboxSwitchesContract,
  setOutboxSwitchContract,
  getLedgerHealthContract,
  listJournalsContract,
  getJournalContract,
  listAuditEntriesContract,
  getAuditEntryContract,
  listApiKeysContract,
  getApiKeyContract,
  createApiKeyContract,
  rotateApiKeyContract,
  revokeApiKeyContract,
  listWebhookEndpointsContract,
  getWebhookEndpointContract,
  createWebhookEndpointContract,
  rotateWebhookSecretContract,
  setWebhookEndpointStatusContract,
  listWebhookDeliveriesContract,
  getWebhookDeliveryContract,
  sendWebhookAgainContract,
  listPartnerTransfersContract,
  getPartnerTransferContract,
  listPartnerEventsContract,
  runCronTickContract,
  runCronDailyContract,
  runCronDailyGetContract,
  runCronDemoResetContract,
  runCronDemoResetGetContract,
  signInAsPersonaContract,
  startDemoVisitorContract,
  continueAsDemoVisitorContract,
  getDemoAuthenticatorContract,
  getDemoTourContract,
  startDemoAuthenticatorSetupContract,
]
