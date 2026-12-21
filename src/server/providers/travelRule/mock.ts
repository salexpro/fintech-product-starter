import 'server-only'

import { createHash } from 'node:crypto'

import type { Json } from '~domain/shared/json'

import { PROVIDER_ERROR_CODES, ProviderError } from '../errors'
import { mockSettlementAt, mockStore, type MockStoreOptions } from '../mock'
import type { TravelRulePort } from './port'

/** What a made-up provider does with every message it gets. */
export type MockCounterpartyOutcome =
  'accepted' | 'not_matched' | 'no_answer' | 'down'

interface MockCounterparty {
  id: string
  name: string
  outcome: MockCounterpartyOutcome
  /** The same, in a sentence, for the table in the docs. */
  description: string
}

/**
 * The providers the mock can reach. Every one is made up. Which one a
 * customer names decides what happens, because the endings of an amount
 * already ask custody and screening for theirs.
 */
export const MOCK_COUNTERPARTIES = [
  {
    id: 'harbor_demo_exchange',
    name: 'Harbor Demo Exchange',
    outcome: 'accepted',
    description: 'Accepts once `MOCK_SETTLE_SECONDS` have passed',
  },
  {
    id: 'quarry_demo_custody',
    name: 'Quarry Demo Custody',
    outcome: 'not_matched',
    description: 'Declines after the same delay: no such customer',
  },
  {
    id: 'lantern_demo_pay',
    name: 'Lantern Demo Pay',
    outcome: 'no_answer',
    description: 'Takes the message and never answers',
  },
  {
    id: 'sable_demo_bank',
    name: 'Sable Demo Bank',
    outcome: 'down',
    description: 'Is down for every try',
  },
] as const satisfies readonly MockCounterparty[]

/** The last two characters of an address the mock knows something about. */
export const MOCK_ADDRESS_ENDINGS = [
  {
    endsWith: 'e1',
    description: 'Belongs to Harbor Demo Exchange, whatever the customer says',
  },
  {
    endsWith: '00',
    description: 'Nothing shows that the customer controls it',
  },
] as const

/** Both tables as Markdown, for docs/providers/travel-rule.md. */
export function mockTravelRuleMarkdown(): string {
  return [
    '| Provider | What it does |',
    '| --- | --- |',
    ...MOCK_COUNTERPARTIES.map((row) => `| ${row.name} | ${row.description} |`),
    '',
    '| Address ends in | What the mock says |',
    '| --- | --- |',
    ...MOCK_ADDRESS_ENDINGS.map(
      (row) => `| \`${row.endsWith}\` | ${row.description} |`
    ),
  ].join('\n')
}

/** What the mock keeps of an exchange: its outcome, never the message. */
interface MockExchange {
  [key: string]: Json
  counterpartyId: string
  outcome: MockCounterpartyOutcome
  /** An ISO time. */
  sentAt: string
}

/**
 * A Travel Rule vendor that runs inside the app. It remembers each
 * exchange in the mock store under the key of the call and works its
 * answer out from the clock it is handed.
 */
export function createMockTravelRule(
  options: MockStoreOptions = {}
): TravelRulePort {
  const exchanges = mockStore<MockExchange>('travelRule', options)

  return {
    async counterparties() {
      return MOCK_COUNTERPARTIES.map(({ id, name }) => ({ id, name }))
    },

    async assessAddress({ address }) {
      const ending = address.slice(-2).toLowerCase()
      return {
        holderId: ending === 'e1' ? MOCK_COUNTERPARTIES[0].id : null,
        controlShown: ending !== '00',
      }
    },

    async send(input) {
      const counterparty = MOCK_COUNTERPARTIES.find(
        ({ id }) => id === input.counterpartyId
      )
      if (!counterparty) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.rejected,
          retryable: false,
          provider: 'travelRule',
          message: 'The mock cannot reach this provider',
        })
      }
      if (counterparty.outcome === 'down') {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.unavailable,
          retryable: true,
          provider: 'travelRule',
          message: 'The mock provider on the other side is down',
        })
      }
      const record = await exchanges.create({
        reference: `mock_tr_${createHash('sha256').update(input.key).digest('hex').slice(0, 32)}`,
        idempotencyKey: input.key,
        data: {
          counterpartyId: counterparty.id,
          outcome: counterparty.outcome,
          sentAt: input.now.toISOString(),
        },
      })
      return { reference: record.reference }
    },

    async getExchange(reference, now) {
      const record = await exchanges.get(reference)
      if (!record) {
        throw new ProviderError({
          code: PROVIDER_ERROR_CODES.invalid_request,
          retryable: false,
          provider: 'travelRule',
          message: 'The mock has no exchange with this reference',
        })
      }
      const { outcome, sentAt } = record.data
      if (
        outcome === 'no_answer' ||
        !mockSettlementAt(new Date(sentAt), now).settled
      ) {
        return { status: 'pending' }
      }
      return outcome === 'accepted'
        ? { status: 'accepted' }
        : { status: 'declined', reason: outcome }
    },
  }
}
