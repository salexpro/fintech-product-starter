import { afterEach, expect, it, vi } from 'vitest'

import type { Tx } from '~server/db/client'
import { isLedgerReachable } from '~server/ledger/reachable'

/** Native files this process has loaded. */
const nativeFiles = () =>
  (
    process.report.getReport() as unknown as { sharedObjects: string[] }
  ).sharedObjects.filter((path) => path.includes('tigerbeetle-node'))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

it('loads no native code of TigerBeetle with the ledger, only with the first call', async () => {
  await import('~server/ledger')
  await import('.')
  const { closeLedger } = await import('./client')
  await import('tigerbeetle-node/dist/bindings.js')
  closeLedger()
  // The health check asks nothing of an app on Postgres
  expect(await isLedgerReachable()).toBeNull()
  expect(nativeFiles()).toEqual([])

  // The check can see it
  await import('tigerbeetle-node')
  expect(nativeFiles()).toHaveLength(1)
})

it('loads nothing of this store while the ledger is in Postgres', async () => {
  let loaded = false
  vi.doMock('.', () => {
    loaded = true
    return { tigerBeetleLedger: { post: async () => ['from TigerBeetle'] } }
  })
  /** Posts nothing, which needs no database. */
  const postIn = async (store: string) => {
    vi.stubEnv('LEDGER_STORE', store)
    vi.resetModules()
    return (await import('~server/ledger')).post({} as Tx, {
      type: 'transfer',
      id: '',
    })
  }
  expect(await postIn('postgres')).toEqual([])
  expect(loaded).toBe(false)
  // The check can see it
  expect(await postIn('tigerbeetle')).toEqual(['from TigerBeetle'])
  expect(loaded).toBe(true)
})
