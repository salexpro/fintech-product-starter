import 'server-only'

import { z } from 'zod'

import { ROOM_ERROR_CODES } from '~domain/limits/room'
import { checkAddress, DESTINATION_KINDS } from '~domain/transfers/destinations'
import { CUSTOMER_TRANSFER_STATES } from '~domain/transfers/display'
import { TRANSFER_FAILURE_CODES } from '~domain/transfers/failure'
import {
  TRANSFER_ERROR_CODES,
  TRANSFER_KINDS,
  TRANSFER_RAILS,
} from '~domain/transfers/transfer'
import {
  PROVIDER_ID_MAX,
  RECIPIENTS,
  WALLET_HOLDERS,
} from '~domain/travel-rule/details'
import { API_ERROR_CODES } from '~lib/api/problem'

import { defineContract, type RouteProblem } from '../contract'
import {
  assetSchema,
  customerRequiredProblem,
  decimalAmountSchema,
  ineligibleProblems,
  pageLimit,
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

const shownAddressSchema = z.string().meta({
  description:
    '0x and 40 hexadecimal characters, with the capitals of the checksum (EIP-55).',
})

const destinationRefSchema = z
  .object({
    id: z.uuid(),
    label: z.string(),
    address: shownAddressSchema,
  })
  .meta({
    id: 'DestinationRef',
    description: 'The address a send on chain went to.',
  })

const providerIdSchema = z.string().min(1).max(PROVIDER_ID_MAX)

const providerOnFile = z.strictObject({
  heldBy: z.literal('provider'),
  providerId: providerIdSchema.nullable().meta({
    description:
      'The provider that holds the wallet, by its id in `providers` of the list. Null when it is another one.',
  }),
})
const selfHosted = z.strictObject({ heldBy: z.literal('self_hosted') })
const toSelf = { recipient: z.literal('self') }
const toOther = {
  recipient: z.literal('other'),
  recipientName: z.string().max(200).meta({
    description:
      'The full name of the person who receives the money there. Empty and meaningless names are refused.',
  }),
}

/** Who holds the wallet and who receives there, as a request says it. */
const destinationDetailsSchema = z
  .union([
    providerOnFile.extend(toSelf),
    providerOnFile.extend(toOther),
    selfHosted.extend(toSelf),
    selfHosted.extend(toOther),
  ])
  .meta({
    id: 'DestinationDetails',
    description:
      'Who holds the wallet behind an address, and who receives money there. Every send to the address uses it.',
  })

const destinationShape = {
  id: z.uuid(),
  kind: z.enum(DESTINATION_KINDS),
  label: z.string().meta({ description: 'What the customer calls it.' }),
  address: shownAddressSchema,
  usableAfter: z.iso.datetime().meta({
    description:
      'When the cool-off of a new address ends. No withdrawal goes to it before this.',
  }),
  usable: z.boolean().meta({
    description: 'Whether a withdrawal can go to it now.',
  }),
  details: z
    .object({
      heldBy: z.enum(WALLET_HOLDERS),
      providerId: z.string().nullable(),
      providerName: z.string().nullable(),
      recipient: z.enum(RECIPIENTS),
    })
    .nullable()
    .meta({
      description:
        'Who holds the wallet and whether the customer receives there. Null for an address added before the app asked: remove it and add it again to send to it.',
    }),
  removedAt: z.iso.datetime().nullable(),
  version: versionSchema,
  createdAt: z.iso.datetime(),
}

const destinationSchema = z.object(destinationShape).meta({
  id: 'Destination',
  description: 'An address outside the platform the customer sends ACUSD to.',
})

const listedDestinationSchema = z
  .object({
    ...destinationShape,
    recipientName: z.string().nullable().meta({
      description:
        'The name the customer gave of another person. Null when they receive it themselves. Only this list has it, never the answer to a write.',
    }),
  })
  .meta({
    id: 'ListedDestination',
    description: 'An address of the customer, as their list shows it.',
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
    state: z.enum(CUSTOMER_TRANSFER_STATES).meta({
      description:
        'Where the transfer stands, in words for the customer. `processing` covers every step that is under way. `in_review` means a person is looking at it: at a withdrawal, whose reason is never given, or at a deposit the bank took back after the money was spent. `stopped` is a withdrawal that had not gone out when the account was paused: it was not sent, and a person decides about it. `completed`, `returned` and `failed` are answers.',
    }),
    final: z.boolean().meta({
      description:
        'True once the customer has their answer. Stop polling then, and read the balances again. A completed bank transfer can still be sent back by the bank later, and then shows as `returned`.',
    }),
    failureCode: z.enum(TRANSFER_FAILURE_CODES).nullable().meta({
      description:
        'Why a transfer was returned or failed, as far as the customer is told. Null for any other state. `RETURNED_LATE` is a deposit the bank took back after it had arrived, so the amount left the balance again. `ADDRESS_REMOVED` is a send stopped because the customer removed its address before it went out. `RECIPIENT_NOT_CONFIRMED` is a send whose recipient the provider on the other side did not know. `NOT_COMPLETED` says only that it did not happen.',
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

const limitReachedProblem: RouteProblem = {
  status: 409,
  code: ROOM_ERROR_CODES.limit_reached,
  description:
    'The amount is over what is left of a limit for 24 hours or for 30 days. `room` says how much may move now and when more may. Nothing was written.',
}

export const createDepositContract = defineContract({
  operationId: 'createDeposit',
  method: 'POST',
  path: '/api/v1/deposits',
  summary: 'Deposit dollars from a linked bank account',
  description:
    "Starts a bank transfer in. The answer is a transfer that is `processing`. The amount shows as pending in the balances once the bank has taken the instruction, and as available once the transfer settles. An amount below the smallest or above the largest deposit, and a funding source that is not one of the customer's, are answered 422 with the field in `errors`. What comes in has a limit for 24 hours and one for 30 days (`GET /api/v1/me/limits`).",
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
  problems: [...ineligibleProblems('deposit'), limitReachedProblem],
})

export const createWithdrawalContract = defineContract({
  operationId: 'createWithdrawal',
  method: 'POST',
  path: '/api/v1/withdrawals',
  summary: 'Withdraw dollars to a bank account, or ACUSD to an address',
  description:
    "Starts a transfer out: dollars to a linked bank account with `fundingSourceId`, or ACUSD to an address on the customer's list with `destinationId`. The amount is in the asset of that choice, and is locked in the same transaction, so it cannot be spent twice. The answer is a transfer that is `processing`. Each withdrawal needs a verification of its own: the grant for `withdrawal:create` covers one. An amount outside the limits of one withdrawal, and an account or an address that is not one of the customer's, are answered 422 with the field in `errors`. What leaves has a limit for 24 hours and one for 30 days, dollars and ACUSD together, and money the bank can still take back cannot leave (`GET /api/v1/me/limits`).",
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
      code: TRANSFER_ERROR_CODES.destination_details_needed,
      description:
        'The address was added before the app asked who receives there. Remove it and add it again.',
    },
    {
      status: 409,
      code: TRANSFER_ERROR_CODES.insufficient_funds,
      description:
        'The customer does not have the amount available. Nothing was locked.',
    },
    limitReachedProblem,
    {
      status: 409,
      code: ROOM_ERROR_CODES.deposit_not_cleared,
      description:
        'A bank can still take back a deposit of the last days, and the customer would no longer have the money. `room` says how much may leave now and when more may. Nothing was written.',
    },
    {
      status: 409,
      code: ROOM_ERROR_CODES.sale_not_settled,
      description:
        'The broker has not paid yet for shares that were sold. `room` says how much may leave now and when more may. Nothing was written.',
    },
    {
      status: 409,
      code: ROOM_ERROR_CODES.recovery_hold,
      description:
        'Somebody got back into the account a short while ago. Nothing leaves until that hold is over, and `room` says when. Nothing was written.',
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
      limit: pageLimit({ max: 50, fallback: 20 }).meta({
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
        waitsUntil: z.iso.datetime().nullable().meta({
          description:
            'Until when a withdrawal does not go out, because somebody got back into the account a short while ago. It goes out by itself after that. Null for every other transfer, and for one that is `in_review` or `stopped`, which waits for a decision and not for a time.',
        }),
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
        destinations: z.array(listedDestinationSchema),
        providers: z
          .array(z.object({ id: z.string(), name: z.string() }))
          .nullable()
          .meta({
            description:
              'The providers that can be named for a new address. Null when the list could not be loaded right now.',
          }),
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
    'Needs a fresh verification for `destination:add`. The address can be used once its cool-off has passed. `details` says who holds the wallet and who receives there, for the Travel Rule. A label, an address or details that are not right are answered 422 with the field in `errors`.',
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
      address: z
        .string()
        .max(200)
        .superRefine((address, ctx) => {
          const check = checkAddress(address)
          if (!check.ok) {
            ctx.addIssue({ code: 'custom', message: check.message })
          }
        })
        .meta({
          description:
            '0x and 40 hexadecimal characters. Mixed case is read as a checksum (EIP-55), and refused when it does not fit.',
        }),
      details: destinationDetailsSchema,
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
    {
      status: 503,
      code: API_ERROR_CODES.service_unavailable,
      description:
        'A provider was named, and the list of providers is not available right now.',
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
