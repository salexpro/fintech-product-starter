import { betterAuth } from 'better-auth'
import { memoryAdapter } from 'better-auth/adapters/memory'
import { describe, expect, it, vi } from 'vitest'

import { PERSONAS } from '~domain/demo/personas'

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

import { AUTH_BASE_PATH } from './auth'
import { demoSessions } from './demo-sessions'
import { DEMO_CLOSED_ENDPOINTS, SERVED_ENDPOINTS } from './served-endpoints'

const ORIGIN = 'http://localhost:3000'
const PATH = '/demo/create-session'
const persona = PERSONAS[0]
/** A new customer a visitor started. */
const VISITOR_ID = 'visitor_0000000000000001'
/** A user who is in the database and whom nobody signs in as. */
const WORLD_ID = 'world_noor_haddad'

/**
 * The library with the demo's endpoint and nothing of the app around it:
 * no closed list of served endpoints. What it refuses over HTTP, the
 * library refuses on its own.
 */
function libraryOnly() {
  const tables: Record<string, Record<string, unknown>[]> = {
    user: [
      {
        id: persona.id,
        email: persona.email,
        name: persona.name,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: VISITOR_ID,
        email: `${VISITOR_ID}@example.org`,
        name: 'A new customer',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: WORLD_ID,
        email: 'noor@example.org',
        name: 'Noor Haddad',
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
    session: [],
    account: [],
    verification: [],
  }
  const auth = betterAuth({
    secret: 'a test secret that is long enough for the library',
    baseURL: ORIGIN,
    basePath: AUTH_BASE_PATH,
    database: memoryAdapter(tables),
    logger: { disabled: true },
    plugins: [demoSessions()],
  })
  return { auth, tables }
}

describe("the demo's session maker", () => {
  it('is marked server-only for the library, at a path the app does not serve', () => {
    const { auth } = libraryOnly()
    const endpoint = auth.api.createDemoSession as unknown as {
      path: string
      options: { metadata?: { SERVER_ONLY?: boolean } }
    }
    expect(endpoint.path).toBe(PATH)
    expect(endpoint.options.metadata?.SERVER_ONLY).toBe(true)
    expect(SERVED_ENDPOINTS).not.toContain(`POST ${PATH}`)
    expect(DEMO_CLOSED_ENDPOINTS).not.toContain(`POST ${PATH}`)
  })

  it('gets nothing over HTTP from the library alone, and makes no session', async () => {
    const { auth, tables } = libraryOnly()
    const response = await auth.handler(
      new Request(`${ORIGIN}${AUTH_BASE_PATH}${PATH}`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ userId: persona.id }),
      })
    )
    expect(response.status).toBe(404)
    expect(response.headers.getSetCookie()).toEqual([])
    expect(tables.session).toEqual([])

    // The same instance serves what it registers for HTTP
    const ok = await auth.handler(new Request(`${ORIGIN}${AUTH_BASE_PATH}/ok`))
    expect(ok.status).toBe(200)
  })

  it('makes a session through the server API, with its signed cookie', async () => {
    const { auth, tables } = libraryOnly()
    const made = await auth.api.createDemoSession({
      body: { userId: persona.id },
      headers: new Headers(),
      returnHeaders: true,
    })
    expect(made.response).toEqual({ userId: persona.id })
    expect(tables.session).toHaveLength(1)
    expect(tables.session[0]).toMatchObject({ userId: persona.id })
    expect(made.headers.getSetCookie().join('\n')).toMatch(/session_token=/)
  })

  it('makes one for a new customer a visitor started', async () => {
    const { auth, tables } = libraryOnly()
    await auth.api.createDemoSession({
      body: { userId: VISITOR_ID },
      headers: new Headers(),
    })
    expect(tables.session).toMatchObject([{ userId: VISITOR_ID }])
  })

  it('makes none for anybody else, or outside demo mode', async () => {
    const { auth, tables } = libraryOnly()
    const make = (userId: string) =>
      auth.api.createDemoSession({ body: { userId }, headers: new Headers() })
    // A real user, so the library would find them: only the check of the
    // id refuses
    expect(tables.user.map((user) => user.id)).toContain(WORLD_ID)
    await expect(make(WORLD_ID)).rejects.toMatchObject({
      statusCode: 404,
    })
    expect(tables.session).toEqual([])
    await expect(make('someone_else')).rejects.toMatchObject({
      statusCode: 404,
    })
    demo.on = false
    try {
      await expect(make(persona.id)).rejects.toMatchObject({
        statusCode: 404,
      })
    } finally {
      demo.on = true
    }
    expect(tables.session).toEqual([])
  })
})
