import 'server-only'

import { inArray } from 'drizzle-orm'

import { PERSONAS } from '~domain/demo/personas'
import type { UserProvisioner } from '~server/auth/adapter'
import type { Db, Executor, Tx } from '~server/db/client'
import { authUser } from '~server/db/schema'
import {
  seedPersonaAddresses,
  seedPersonas,
  seedReferenceData,
} from '~server/db/seed'

import { buildDemoWorld, worldTimeline, type DemoWorldSummary } from './build'
import { WORLD_CUSTOMERS } from './cast'

export * from './build'
export * from './cast'
export * from './check'
export { worldStepMs } from './drive'

/**
 * Puts the whole demo in place in `tx`, on a database that holds
 * nothing of it yet: the reference data, the six personas with their
 * roles, credentials and addresses, and the world around them. The
 * reset runs it after emptying the database. Each step is safe to run
 * on a database that already has the reference data and the personas,
 * as one set up by `pnpm demo:seed` has.
 */
export async function seedDemoWorld(
  tx: Tx,
  input: { now: Date; provision: UserProvisioner }
): Promise<DemoWorldSummary> {
  // Verified, and given their addresses, before the history starts
  const { cleanDay } = worldTimeline(input.now)
  // The seed steps open a transaction per persona: savepoints of this one
  const db = tx as unknown as Db
  await seedReferenceData(tx)
  await seedPersonas(db, input.provision, PERSONAS, cleanDay)
  await seedPersonaAddresses(db, PERSONAS, cleanDay)
  return buildDemoWorld(tx, { now: input.now })
}

/** Whether the world has been built in this database. */
export async function hasDemoWorld(db: Executor): Promise<boolean> {
  const [found] = await db
    .select({ id: authUser.id })
    .from(authUser)
    .where(
      inArray(
        authUser.id,
        WORLD_CUSTOMERS.map((customer) => customer.id)
      )
    )
    .limit(1)
  return found !== undefined
}
