import { randomUUID } from 'node:crypto'
import { inject, vi } from 'vitest'

import { chooseLedgerStore } from '~server/ledger/choice'
import { tigerBeetle } from '~server/ledger/tigerbeetle/client'

import { createTestDb } from './test-db'

/**
 * The run's TigerBeetle, for one test file, or null when the run did not
 * ask for one (tigerbeetle.global.ts):
 *
 *   describe.skipIf(!tigerBeetleInfo)('...', () => {
 */
export const tigerBeetleInfo = inject('tigerBeetle')

/**
 * The files share that TigerBeetle, and nothing in it can be deleted. So
 * each has a namespace of its own: ids made in one are never those of
 * another, and a query that asks for its namespaceTag finds only its own
 * records.
 */
export const testNamespace = randomUUID()

/**
 * Puts the ledger of this test file in TigerBeetle, as the settings of an
 * app would. Call it before anything reads them.
 */
export function setTigerBeetleStore(addresses = tigerBeetleInfo?.addresses) {
  vi.stubEnv('LEDGER_STORE', 'tigerbeetle')
  vi.stubEnv('TIGERBEETLE_ADDRESSES', addresses)
  vi.stubEnv('TIGERBEETLE_CLUSTER_ID', tigerBeetleInfo?.clusterId)
}

/** A database as createTestDb makes it, with a namespace in TigerBeetle. */
export async function createTigerBeetleDb(options?: { poolMax?: number }) {
  const t = await createTestDb(options)
  await chooseLedgerStore(t.db, 'tigerbeetle')
  return t
}

/** Runs `first` when the next chain is on its way. */
export function onNextChain(first: () => void | Promise<void>) {
  const send = tigerBeetle.createTransfers
  return vi
    .spyOn(tigerBeetle, 'createTransfers')
    .mockImplementationOnce(async (batch) => {
      await first()
      return send(batch)
    })
}
