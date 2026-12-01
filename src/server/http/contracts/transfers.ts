import 'server-only'

import { z } from 'zod'

import { DESTINATION_KINDS } from '~domain/transfers/destinations'
import { TRANSFER_DISPLAY_STATES } from '~domain/transfers/display'
import { TRANSFER_FAILURE_CODES } from '~domain/transfers/failure'
import {
  TRANSFER_ERROR_CODES,
  TRANSFER_KINDS,
  TRANSFER_RAILS,
} from '~domain/transfers/transfer'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract } from '../contract'
import {
  assetSchema,
  customerRequiredProblem,
  decimalAmountSchema,
  ineligibleProblems,
  timelineEntrySchema,
  versionSchema,
} from './shared'

// Deposits and withdrawals. docs/flows has the story of each.

const fundingSourceSchema = z
  .object({
    id: z.string().meta({
      description: 'Send it as `fundingSourceId` to use this account.',
    }),
    label: z.string().meta({ description: 'What the customer calls it.' }),
    bankName: z.string(),
    accountEnding: z.string().meta({
      description:
        'The last four digits of the account number. The rest is never sent.',
    }),
  })
  .meta({
    id: 'FundingSource',
    description:
      'A bank account of the customer that is linked to the platform. A deposit comes from one and a bank withdrawal goes to one.',
  })

const destinationRefSchema = z
  .object({
    id: z.uuid(),
    label: z.string(),
    address: z.string().meta({
      description: '0x and 40 hexadecimal characters, in lower case.',
    }),
  })
  .meta({
    id: 'DestinationRef',
    description: 'The address a send on chain went to.',
  })

const destinationSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(DESTINATION_KINDS),
    label: z.string().meta({ description: 'What the customer calls it.' }),
    address: z.string().meta({
      description: '0x and 40 hexadecimal characters, in lower case.',
    }),
    usableAfter: z.iso.datetime().meta({
      description:
        'When the cool-off of a new address ends. No withdrawal goes to it before this.',
    }),
    usable: z.boolean().meta({
      description: 'Whether a withdrawal can go to it now.',
    }),
    removedAt: z.iso.datetime().nullable(),
    version: versionSchema,
    createdAt: z.iso.datetime(),
  })
  .meta({
    id: 'Destination',
    description: 'An address outside the platform the customer sends ACUSD to.',
  })

const transferSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(TRANSFER_KINDS),
    rail: z.enum(TRANSFER_RAILS).meta({
      description:
        'How the money travels: `bank` for dollars, `chain` for the stablecoin.',
    }),
    asset: assetSchema,
    amount: decimalAmountSchema,
    state: z.enum(TRANSFER_DISPLAY_STATES).meta({
      description:
        'Where the transfer stands, in words for the customer. `processing` covers every step that is under way. `in_review` means a person is looking at it, and the reason is never given. `completed`, `returned` and `failed` are answers.',
    }),
    final: z.boolean().meta({
      description:
        'True once the customer has their answer. Stop polling then, and read the balances again. A completed bank transfer can still be sent back by the bank later, and then shows as `returned`.',
    }),
    failureCode: z.enum(TRANSFER_FAILURE_CODES).nullable().meta({
      description:
        'Why a transfer was returned or failed, as far as the customer is told. Null for any other state. `RETURNED_LATE` is a deposit the bank took back after it had arrived, so the amount left the balance again. `ADDRESS_REMOVED` is a send stopped because the customer removed its address before it went out. `NOT_COMPLETED` says only that it did not happen.',
    }),
    fundingSource: fundingSourceSchema.nullable().meta({
      description: 'The linked bank account of a bank transfer.',
    }),
    destination: destinationRefSchema.nullable().meta({
      description: 'The address of a send on chain.',
    }),
    createdAt: z.iso.datetime(),
    completedAt: z.iso.datetime().nullable().meta({
      description: 'When it settled or ended. Null while it is under way.',
    }),
  })
  .meta({
    id: 'Transfer',
    description:
      'A deposit or a withdrawal. A new one is `processing`, and stays so until the ledger says otherwise: nothing is shown as done before it is.',
  })

const transferCreated = {
  201: {
    description:
      'The transfer was created and is `processing`. Poll `GET /api/v1/transfers/{transferId}` until it is final.',
    body: z.object({ transfer: transferSchema }),
  },
} as const

export const listFundingSourcesContract = defineContract({
  operationId: 'listFundingSources',
  method: 'GET',
  path: '/api/v1/funding-sources',
  summary: 'The linked bank accounts of the customer',
  description:
    'The accounts a deposit can come from and a bank withdrawal can go to. The demo gives every customer the same two made-up accounts. There is no way to type an account number.',
  tag: 'Transfers',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'The linked accounts.',
      body: z.object({ fundingSources: z.array(fundingSourceSchema) }),
    },
  },
  problems: [customerRequiredProblem],
})

export const createDepositContract = defineContract({
  operationId: 'createDeposit',
  method: 'POST',
  path: '/api/v1/deposits',
  summary: 'Deposit dollars from a linked bank account',
  description:
    "Starts a bank transfer in. The answer is a transfer that is `processing`. The amount shows as pending in the balances once the bank has taken the instruction, and as available once the transfer settles. An amount below the smallest or above the largest deposit, and a funding source that is not one of the customer's, are answered 422 with the field in `errors`.",
  tag: 'Transfers',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: 'transfer',
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    body: z.object({
      amount: decimalAmountSchema,
      fundingSourceId: z.string().min(1).max(64),
    }),
  },
  responses: transferCreated,
  problems: ineligibleProblems('deposit'),
})

export const createWithdrawalContract = defineContract({
  operationId: 'createWithdrawal',
  method: 'POST',
  path: '/api/v1/withdrawals',
  summary: 'Withdraw dollars to a bank account, or ACUSD to an address',
  description:
    "Starts a transfer out: dollars to a linked bank account with `fundingSourceId`, or ACUSD to an address on the customer's list with `destinationId`. The amount is in the asset of that choice, and is locked in the same transaction, so it cannot be spent twice. The answer is a transfer that is `processing`. Each withdrawal needs a verification of its own: the grant for `withdrawal:create` covers one. An amount outside the limits of one withdrawal, and an account or an address that is not one of the customer's, are answered 422 with the field in `errors`.",
  tag: 'Transfers',
  auth: 'session',
  permission: null,
  stepUp: 'withdrawal:create',
  idempotent: true,
  resource: 'transfer',
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    body: z.union([
      z.strictObject({
        amount: decimalAmountSchema.meta({ description: 'In dollars.' }),
        fundingSourceId: z.string().min(1).max(64),
      }),
      z.strictObject({
        amount: decimalAmountSchema.meta({ description: 'In ACUSD.' }),
        destinationId: z.uuid(),
      }),
    ]),
  },
  responses: transferCreated,
  problems: [
    ...ineligibleProblems('withdraw'),
    {
      status: 409,
      code: TRANSFER_ERROR_CODES.destination_cooling_off,
      description:
        'The address was added too recently. `detail` says from when it can be used.',
    },
    {
      status: 409,
      code: TRANSFER_ERROR_CODES.insufficient_funds,
      description:
        'The customer does not have the amount available. Nothing was locked.',
    },
  ],
})

export const listTransfersContract = defineContract({
  operationId: 'listTransfers',
  method: 'GET',
  path: '/api/v1/transfers',
  summary: 'The deposits and withdrawals of the customer',
  description:
    'Newest first, a page at a time. Pass `nextCursor` back as `cursor` for the next page. A cursor this API did not hand out is answered 422.',
  tag: 'Transfers',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {
    query: z.object({
      cursor: z.string().min(1).max(200).optional().meta({
        description: 'The `nextCursor` of the page before.',
      }),
      limit: z.coerce.number().int().min(1).max(50).default(20).meta({
        description: 'How many to return, 20 unless given.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'One page of transfers.',
      body: z.object({
        transfers: z.array(transferSchema),
        nextCursor: z.string().nullable().meta({
          description: 'Null on the last page.',
        }),
      }),
    },
  },
  problems: [customerRequiredProblem],
})

export const getTransferContract = defineContract({
  operationId: 'getTransfer',
  method: 'GET',
  path: '/api/v1/transfers/{transferId}',
  summary: 'One transfer, with its timeline',
  description:
    'The transfer and the steps it has taken so far, in words for the customer. While the transfer is under way, or a completed bank transfer can still be sent back, asking also starts a short run of background work, so a customer who is watching sees the next step.',
  tag: 'Transfers',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 240, windowSeconds: 60 },
  request: {
    params: z.object({ transferId: z.uuid() }),
  },
  responses: {
    200: {
      description: 'The transfer and its timeline, oldest step first.',
      body: z.object({
        transfer: transferSchema,
        timeline: z.array(timelineEntrySchema),
      }),
    },
  },
  problems: [
    customerRequiredProblem,
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description: 'The customer has no transfer with this id.',
    },
  ],
})

export const listDestinationsContract = defineContract({
  operationId: 'listDestinations',
  method: 'GET',
  path: '/api/v1/destinations',
  summary: 'The addresses the customer can send ACUSD to',
  description:
    'Oldest first. A removed address is left out. A new one cannot be used until its cool-off has passed: `usable` says whether it can be now.',
  tag: 'Transfers',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  rateLimit: { limit: 120, windowSeconds: 60 },
  request: {},
  responses: {
    200: {
      description: 'The addresses, and the cool-off a new one waits.',
      body: z.object({
        destinations: z.array(destinationSchema),
        coolOffHours: z.int().min(0).meta({
          description: 'How long a new address waits before it can be used.',
        }),
      }),
    },
  },
  problems: [customerRequiredProblem],
})

export const addDestinationContract = defineContract({
  operationId: 'addDestination',
  method: 'POST',
  path: '/api/v1/destinations',
  summary: 'Add an address to send ACUSD to',
  description:
    'Needs a fresh verification for `destination:add`. The address can be used once its cool-off has passed. A label or an address that is not one is answered 422 with the field in `errors`.',
  tag: 'Transfers',
  auth: 'session',
  permission: null,
  stepUp: 'destination:add',
  idempotent: true,
  resource: null,
  rateLimit: { limit: 10, windowSeconds: 60 },
  request: {
    body: z.object({
      label: z.string().max(200),
      address: z.string().max(200),
    }),
  },
  responses: {
    201: {
      description: 'The address was added, and is in its cool-off.',
      body: z.object({ destination: destinationSchema }),
    },
  },
  problems: [
    ...ineligibleProblems('withdraw'),
    {
      status: 409,
      code: TRANSFER_ERROR_CODES.destination_exists,
      description: 'The address is on the list already.',
    },
  ],
})

export const removeDestinationContract = defineContract({
  operationId: 'removeDestination',
  method: 'DELETE',
  path: '/api/v1/destinations/{destinationId}',
  summary: 'Take an address off the list',
  description:
    'No new withdrawal can go to it. A withdrawal to it that has not been sent yet is stopped, and its amount is available again. One already handed to the network still goes. Removing an address that is gone already changes nothing.',
  tag: 'Transfers',
  auth: 'session',
  permission: null,
  stepUp: null,
  idempotent: true,
  resource: null,
  rateLimit: { limit: 30, windowSeconds: 60 },
  request: {
    params: z.object({ destinationId: z.uuid() }),
  },
  responses: {
    200: {
      description: 'The address, removed.',
      body: z.object({ destination: destinationSchema }),
    },
  },
  problems: [
    customerRequiredProblem,
    {
      status: 404,
      code: API_ERROR_CODES.not_found,
      description: 'The customer has no address with this id.',
    },
  ],
})
