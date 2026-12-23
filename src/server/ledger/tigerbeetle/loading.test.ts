import { expect, it } from 'vitest'

/** Native files this process has loaded. */
const nativeFiles = () =>
  (
    process.report.getReport() as unknown as { sharedObjects: string[] }
  ).sharedObjects.filter((path) => path.includes('tigerbeetle-node'))

it('loads no native code of TigerBeetle with the ledger, only with the first call', async () => {
  await import('~server/ledger')
  await import('./ids')
  const { closeLedger } = await import('./client')
  await import('tigerbeetle-node/dist/bindings.js')
  closeLedger()
  expect(nativeFiles()).toEqual([])

  // The check can see it
  await import('tigerbeetle-node')
  expect(nativeFiles()).toHaveLength(1)
})
