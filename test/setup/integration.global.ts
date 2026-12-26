import { PostgreSqlContainer } from '@testcontainers/postgresql'
import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import type { TestProject } from 'vitest/node'

import { createDb, createPool } from '~server/db/client'
import { runMigrations } from '~server/db/migrate'
import { seedReferenceData } from '~server/db/seed'

import { setUpTigerBeetle } from './tigerbeetle.global'

/**
 * Runs once before the integration tests.
 *
 * It starts one Postgres 17 container, creates a template database,
 * applies every migration to it and seeds the reference data. Each test
 * file then clones the template into a database of its own (see
 * test-db.ts), which takes a fraction of the time migrating would.
 *
 * Set TEST_DATABASE_URL to use a Postgres that is already running
 * instead of a container. The user must be allowed to create databases.
 *
 * A run that asks for a TigerBeetle gets one too (tigerbeetle.global.ts).
 */
export interface TestDbInfo {
  /** Connection string to the maintenance database, for CREATE DATABASE. */
  adminUrl: string
  /** Name of the migrated template database. */
  template: string
}

declare module 'vitest' {
  export interface ProvidedContext {
    testDb: TestDbInfo
  }
}

const IMAGE = 'postgres:17-alpine'

async function startContainer() {
  const container = await new PostgreSqlContainer(IMAGE)
    // Durability is pointless for a database that lives for one run.
    .withCommand([
      'postgres',
      '-c',
      'fsync=off',
      '-c',
      'synchronous_commit=off',
      '-c',
      'full_page_writes=off',
      '-c',
      'max_connections=300',
    ])
    .withTmpFs({ '/var/lib/postgresql/data': 'rw' })
    .start()
  return {
    adminUrl: container.getConnectionUri(),
    stop: () => container.stop(),
  }
}

/** The same server, another database. */
export function databaseUrlFor(adminUrl: string, database: string) {
  const url = new URL(adminUrl)
  url.pathname = `/${database}`
  return url.toString()
}

async function withAdmin<T>(
  adminUrl: string,
  work: (client: Client) => Promise<T>
) {
  const client = new Client({ connectionString: adminUrl })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

export default async function setup(project: TestProject) {
  const external = process.env.TEST_DATABASE_URL
  const server = external
    ? { adminUrl: external, stop: async () => {} }
    : await startContainer()
  const template = `acme_template_${randomBytes(4).toString('hex')}`
  let tigerBeetle: Awaited<ReturnType<typeof setUpTigerBeetle>>

  try {
    await withAdmin(server.adminUrl, (admin) =>
      admin.query(`CREATE DATABASE "${template}"`)
    )

    const pool = createPool(databaseUrlFor(server.adminUrl, template), {
      max: 1,
    })
    try {
      const db = createDb(pool)
      await runMigrations(db)
      await seedReferenceData(db)
    } finally {
      // Postgres refuses to clone a database that has open connections.
      await pool.end()
    }
    tigerBeetle = await setUpTigerBeetle()
  } catch (error) {
    await server.stop()
    throw error
  }

  project.provide('testDb', { adminUrl: server.adminUrl, template })
  project.provide('tigerBeetle', tigerBeetle.info)

  return async () => {
    await tigerBeetle.stop()
    if (external) {
      await withAdmin(server.adminUrl, (admin) =>
        admin.query(`DROP DATABASE IF EXISTS "${template}" WITH (FORCE)`)
      )
    }
    await server.stop()
  }
}
