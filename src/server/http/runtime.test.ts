import { afterEach, describe, expect, it } from 'vitest'

import { getRouteRuntime, setRouteRuntime, withRouteRuntime } from './runtime'

const at = (iso: string) => new Date(iso)

afterEach(() => setRouteRuntime(undefined))

describe('withRouteRuntime', () => {
  it('gives the work, and what it awaits, the runtime it was handed', async () => {
    const clock = at('2026-12-01T04:00:00.000Z')
    const seen = await withRouteRuntime({ now: () => clock }, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1))
      return getRouteRuntime().now()
    })
    expect(seen).toBe(clock)
  })

  it('leaves the rest of the process on its own runtime, at the same time', async () => {
    const outside = at('2026-01-01T00:00:00.000Z')
    const inside = at('2026-12-01T04:00:00.000Z')
    setRouteRuntime({ now: () => outside })

    let release = () => {}
    const paused = new Promise<void>((resolve) => (release = resolve))
    const scoped = withRouteRuntime({ now: () => inside }, async () => {
      await paused
      return getRouteRuntime().now()
    })
    // While the scoped work waits, another request reads its own clock
    expect(getRouteRuntime().now()).toBe(outside)
    release()
    expect(await scoped).toBe(inside)
    expect(getRouteRuntime().now()).toBe(outside)
  })

  it('keeps what it was not handed from the runtime around it', async () => {
    setRouteRuntime({ cronSecret: 'test-only-cron-secret-0001' })
    const secret = await withRouteRuntime(
      { now: () => at('2026-12-01T04:00:00.000Z') },
      async () => getRouteRuntime().cronSecret
    )
    expect(secret).toBe('test-only-cron-secret-0001')
  })
})
