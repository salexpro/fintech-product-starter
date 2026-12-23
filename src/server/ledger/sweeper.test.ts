import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

/** The sweepers a run of background work has, on a store. */
async function sweepersOn(store: string) {
  vi.stubEnv('LEDGER_STORE', store)
  vi.resetModules()
  const { sweepers } = await import('~server/work/sweepers')
  return sweepers.all().map(({ name }) => name)
}

it('is part of a run only with the ledger in TigerBeetle, before the bank', async () => {
  const without = await sweepersOn('postgres')
  expect(without).not.toContain('ledger.tigerbeetle')
  const bank = without.indexOf('reconciliation.bank')
  expect(await sweepersOn('tigerbeetle')).toEqual(
    without.toSpliced(bank, 0, 'ledger.tigerbeetle')
  )
})
