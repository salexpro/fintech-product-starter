import { permissionsFor } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import { customerActionGate } from '~domain/customers/ops-gate'
import { freezeOutcomeOf } from '~domain/customers/under-way'
import { secondFactorGate } from '~domain/recovery/second-factor-gate'
import type { OpsConversionSummary } from '~components/ops/conversions/conversions-query'
import type { OpsOrderSummary } from '~components/ops/orders/orders-query'
import type { OpsTransferSummary } from '~components/ops/transfers/transfers-query'

import type { OpsCustomer } from './customers-query'

/** Records for the tests of the customer screens, as the API sends them. */

export const CUSTOMER_ID = '5d0c7a1e-2b3f-4a86-9c57-1f0e8d7b6a42'
const id = (n: number) =>
  `0b9f8a52-4c11-4f7e-9d0a-${String(n).padStart(12, '0')}`

export const transfer = (
  n: number,
  patch: Partial<OpsTransferSummary> = {}
): OpsTransferSummary => ({
  id: id(n),
  kind: 'withdrawal',
  rail: 'bank',
  state: 'submitting',
  parkedFrom: null,
  reason: null,
  reasonLabel: null,
  customerId: CUSTOMER_ID,
  customerName: 'Jordan Reyes',
  asset: 'USD',
  amount: `${100 + n}.00`,
  providerReference: null,
  createdAt: `2026-03-02T09:${String(n).padStart(2, '0')}:00.000Z`,
  parkedAt: null,
  version: 1,
  ...patch,
})

export const order = (
  n: number,
  patch: Partial<OpsOrderSummary> = {}
): OpsOrderSummary => ({
  id: id(n),
  customerId: CUSTOMER_ID,
  customerName: 'Jordan Reyes',
  symbol: 'NOVA',
  side: 'buy',
  type: 'limit',
  quantity: '4.000000',
  filledQuantity: '0.000000',
  limitPrice: '36.0000',
  worstPrice: '36.0000',
  lockedAmount: '144.00',
  filledAmount: '0.00',
  state: 'submitted',
  reasonCode: null,
  cancelRequested: false,
  attempt: 0,
  nextAttemptAt: null,
  pollingEndsAt: '2026-03-04T09:00:00.000Z',
  stuck: null,
  expiresAt: '2026-03-03T09:00:00.000Z',
  createdAt: `2026-03-02T09:${String(n).padStart(2, '0')}:00.000Z`,
  updatedAt: '2026-03-02T09:00:00.000Z',
  version: 1,
  ...patch,
})

export const conversion = (
  n: number,
  patch: Partial<OpsConversionSummary> = {}
): OpsConversionSummary => ({
  id: id(n),
  customerId: CUSTOMER_ID,
  customerName: 'Jordan Reyes',
  direction: 'mint',
  usdAmount: '250.00',
  acusdAmount: '250.000000',
  state: 'confirmed',
  reasonCode: null,
  attempt: 1,
  nextAttemptAt: null,
  pollingSince: null,
  pollingEndsAt: '2026-03-03T09:00:00.000Z',
  stuck: null,
  createdAt: `2026-03-02T09:${String(n).padStart(2, '0')}:00.000Z`,
  updatedAt: '2026-03-02T09:00:00.000Z',
  version: 2,
  ...patch,
})

/** What a freeze does to a payout by bank, in the words of the server. */
export const outcomeFor = (
  { state, parkedFrom }: Pick<OpsTransferSummary, 'state' | 'parkedFrom'>,
  inForce: boolean
) => {
  const { effect, before, after } = freezeOutcomeOf({
    type: 'transfer',
    kind: 'withdrawal',
    rail: 'bank',
    state,
    parkedFrom,
    mayHaveLeft: false,
  })
  return { effect, note: inForce ? after : before, inForce }
}

const OPEN = { allowed: true } as const
const closed = (
  reason: 'ACCOUNT_RESTRICTED' | 'SECOND_FACTOR_REQUIRED',
  label: string
) => ({ allowed: false, reason, label }) as const
const FROZEN = closed('ACCOUNT_RESTRICTED', 'The account is frozen')

const USD = { code: 'USD', name: 'US dollar', kind: 'fiat', scale: 2 } as const
const NOVA = {
  code: 'NOVA',
  name: 'Nova Grid Power',
  kind: 'equity',
  scale: 6,
} as const

/** A customer as a person with these roles is shown them. */
export function customerFor(
  roles: Role[],
  patch: Partial<OpsCustomer> = {}
): OpsCustomer {
  const status = patch.status ?? 'active'
  const isFrozen = status === 'restricted'
  const leaving = transfer(3)
  const gone = transfer(4, { state: 'submitted' })
  return {
    id: CUSTOMER_ID,
    kind: 'person',
    status,
    name: 'Jordan Reyes',
    email: 'jordan.reyes@example.org',
    verifiedAt: '2026-01-05T10:00:00.000Z',
    createdAt: '2026-01-05T09:00:00.000Z',
    version: 7,
    user: { id: 'user_jordan', name: 'Jordan Reyes', secondFactor: true },
    frozen: isFrozen
      ? {
          at: '2026-03-02T09:30:00.000Z',
          reason: 'TAKEOVER_REPORTED',
          reasonLabel: 'The customer says it was not them',
          by: { id: 'user_riley', name: 'Riley Chen' },
        }
      : null,
    capabilities: isFrozen
      ? { deposit: FROZEN, withdraw: FROZEN, trade: FROZEN, convert: FROZEN }
      : { deposit: OPEN, withdraw: OPEN, trade: OPEN, convert: OPEN },
    money: {
      asOf: '2026-03-02T09:31:00.000Z',
      total: '1384.50',
      positions: [
        {
          asset: USD,
          quantity: '1214.79',
          available: '1010.79',
          locked: '204.00',
          due: '0.00',
          pending: '50.00',
          price: null,
          priceDayAgo: null,
          value: '1214.79',
        },
        {
          asset: NOVA,
          quantity: '4.000000',
          available: '4.000000',
          locked: '0.000000',
          due: '0.000000',
          pending: '0.000000',
          price: '42.4275',
          priceDayAgo: null,
          value: '169.71',
        },
        {
          asset: { ...USD, code: 'ACUSD', name: 'Acme USD', scale: 6 },
          quantity: '0.000000',
          available: '0.000000',
          locked: '0.000000',
          due: '0.000000',
          pending: '0.000000',
          price: null,
          priceDayAgo: null,
          value: '0.00',
        },
      ],
    },
    application: {
      type: 'kyc',
      id: id(90),
      state: 'approved',
      politicallyExposed: false,
    },
    underWay: {
      transfers: [
        { transfer: gone, freeze: outcomeFor(gone, isFrozen) },
        { transfer: leaving, freeze: outcomeFor(leaving, isFrozen) },
      ],
      orders: [],
      conversions: [],
    },
    latest: {
      transfers: [transfer(1, { kind: 'deposit', state: 'settled' })],
      orders: [order(2, { state: 'filled' })],
      conversions: [conversion(5)],
    },
    holds: [],
    addresses: [
      {
        id: id(70),
        label: 'New wallet',
        address: '0x5eed...0bad',
        heldBy: 'self_hosted',
        providerName: null,
        usable: false,
        usableAfter: '2026-03-03T08:00:00.000Z',
        addedAt: '2026-03-02T08:00:00.000Z',
      },
    ],
    timeline: [
      {
        id: '1',
        state: 'active',
        at: '2026-01-05T09:00:00.000Z',
        title: 'Opened',
        tone: 'done',
      },
      ...(isFrozen
        ? [
            {
              id: '2',
              state: 'restricted',
              at: '2026-03-02T09:30:00.000Z',
              title: 'Frozen',
              description: 'The customer says it was not them. By Riley Chen.',
              tone: 'attention' as const,
            },
          ]
        : []),
    ],
    approval: { needed: isFrozen, because: null, pending: null },
    actions: customerActionGate({
      customer: { status },
      permissions: permissionsFor(roles),
      actorId: 'user_morgan',
      customerUserId: 'user_jordan',
    }),
    secondFactor: {
      approval: { needed: true, because: null, pending: null },
      actions: secondFactorGate({
        customer: { status },
        hasSecondFactor: patch.user?.secondFactor ?? true,
        permissions: permissionsFor(roles),
        actorId: 'user_morgan',
        customerUserId: 'user_jordan',
      }),
    },
    auditTrail: { entries: [], truncated: false },
    ...patch,
  }
}

/** One without an authenticator app: they can do everything but withdraw. */
export const NO_AUTHENTICATOR: Pick<OpsCustomer, 'capabilities'> = {
  capabilities: {
    deposit: OPEN,
    withdraw: closed(
      'SECOND_FACTOR_REQUIRED',
      'No authenticator app is set up'
    ),
    trade: OPEN,
    convert: OPEN,
  },
}
