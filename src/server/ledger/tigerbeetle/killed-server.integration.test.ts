import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { TestDb } from '~test/setup/test-db'
import {
  createTigerBeetleDb,
  setTigerBeetleStore,
  tigerBeetleInfo,
} from '~test/setup/test-tigerbeetle'
import {
  startTigerBeetle,
  tigerBeetleStart,
} from '~test/setup/tigerbeetle.global'
import { createWorld, moneyFlows } from '~test/support/money-flows'

import { health } from '../health'
import { closeLedger, tigerBeetle } from './client'

// A TigerBeetle that is killed while a flow is under way, and started again

describe.skipIf(!tigerBeetleInfo)('a TigerBeetle', () => {
  let t: TestDb
  let server: Awaited<ReturnType<typeof startTigerBeetle>>

  beforeAll(async () => {
    // One of its own, since the other test files need theirs. It starts again
    // once the file is gone
    server = await startTigerBeetle(
      `while true; do ${tigerBeetleStart()}; while test -e /tmp/down; do sleep 0.1; done; done`
    )
    setTigerBeetleStore(server.info.addresses)
    t = await createTigerBeetleDb()
  })
  afterAll(async () => {
    closeLedger()
    await t?.close()
    await server?.stop()
  })

  async function inServer(command: string) {
    const done = await server.container.exec(['sh', '-c', command])
    expect(done, command).toMatchObject({ exitCode: 0 })
  }
  const kill = () => inServer('touch /tmp/down && pkill -9 -x tigerbeetle')
  const start = () => inServer('rm /tmp/down')

  // The first chain is that of the request, and the third of background work
  it.each([
    { chain: 1, gone: 'longer than a call waits', pause: 6_000 },
    { chain: 1, gone: 'a moment', pause: 500 },
    { chain: 3, gone: 'longer than a call waits', pause: 6_000 },
  ])(
    'that is killed before chain $chain of a flow, and gone for $gone, changes nothing about its end',
    async ({ chain: target, pause }) => {
      const world = await createWorld(t)
      const flow = moneyFlows['a withdrawal']
      const undisturbed = await world.run(flow)
      const send = tigerBeetle.createTransfers
      let chainsToGo = 0
      let started: Promise<void> | undefined
      const watch = vi.spyOn(tigerBeetle, 'createTransfers')
      watch.mockImplementation(async (chain) => {
        if (chainsToGo > 0 && --chainsToGo === 0) {
          await kill()
          started = sleep(pause).then(start)
        }
        return send(chain)
      })

      const end = await world.run(flow, () => (chainsToGo = target))
      await started
      watch.mockRestore()
      world.close()

      expect(started).toBeDefined()
      expect(end).toEqual(undisturbed)
      // The customer was told to try again, unless it was back in time or
      // nobody was waiting
      const answers = new Set(world.answers.map(({ status }) => status))
      expect([...answers]).toEqual(
        target === 1 && pause > 5_000 ? [201, 503] : [201]
      )
      expect(await health(t.db)).toMatchObject({ ok: true })
    },
    60_000
  )
})
