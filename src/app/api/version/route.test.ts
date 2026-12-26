import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

const demo = vi.hoisted(() => ({ on: false }))

vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

import { EnvError } from '~lib/env'
import { siteConfig } from '~lib/site'
import { setRouteRuntime } from '~server/http/runtime'

import { GET } from './route'

// The version needs no database and no identity provider: asking for
// either fails this test
beforeAll(() => {
  setRouteRuntime({
    databaseConfigured: false,
    get db(): never {
      throw new EnvError('the version route asked for the database')
    },
    get auth(): never {
      throw new EnvError('the version route asked for the auth adapter')
    },
    stepUpEnforcement: 'on',
    now: () => new Date(),
  })
})

afterAll(() => setRouteRuntime(undefined))

beforeEach(() => {
  demo.on = false
})

async function version() {
  const response = await GET(new Request('http://localhost:3000/api/version'), {
    params: Promise.resolve({}),
  })
  expect(response.status).toBe(200)
  return response.json()
}

describe('GET /api/version', () => {
  it('says the deployment is the demo in demo mode', async () => {
    demo.on = true
    expect(await version()).toMatchObject({ demo: true })
  })

  it('says it is not the demo outside demo mode', async () => {
    expect(await version()).toMatchObject({
      name: siteConfig.name,
      demo: false,
    })
  })
})
