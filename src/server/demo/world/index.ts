import 'server-only'

import { inArray } from 'drizzle-orm'

import { PERSONAS } from '~domain/demo/personas'
import type { UserProvisioner } from '~server/auth/adapter'
import type { Executor, Tx } from '~server/db/client'
import { authUser } from '~server/db/schema'
import {
  seedPersonaAddresses,
  seedPersonas,
  seedReferenceData,
} from '~server/db/seed'

import { buildDemoWorld, worldTimeline, type DemoWorldSummary } from './build'
import { WORLD_CUSTOMERS } from './cast'
import { inWorld } from './drive'

export * from './build'
export * from './cast'
export * from './check'
export { worldStepMs } from './drive'

interface DemoWorldInput {
  now: Date
  provision: UserProvisioner
}

/**
 * Puts the reference data and the seven personas in place in `tx`, with
 * their roles, credentials and addresses, as of the first day of the
 * world built at `now`: verified before the history starts. Safe to run
 * on a database that has them already.
 */
export async function seedDemoPeople(
  tx: Tx,
  { now, provision }: DemoWorldInput
): Promise<void> {
  const { opened } = worldTimeline(now)
  await inWorld(tx, opened, async (world) => {
    await seedReferenceData(world.tx)
    await seedPersonas(world.db, provision, PERSONAS, opened)
    await seedPersonaAddresses(world.db, PERSONAS, opened)
  })
}

/**
 * Puts the whole demo in place in `tx`, on a database that holds
 * nothing of it yet: the people, and the world around them. The reset
 * runs it after emptying the database, and `pnpm demo:seed` on one that
 * has the people already.
 */
export async function seedDemoWorld(
  tx: Tx,
  input: DemoWorldInput
): Promise<DemoWorldSummary> {
  await seedDemoPeople(tx, input)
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
