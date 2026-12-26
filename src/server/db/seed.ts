import 'server-only'

import { and, eq, sql } from 'drizzle-orm'

import { PERSONAS, type Persona } from '~domain/demo/personas'
import { ASSETS, INSTRUMENTS } from '~domain/money/assets'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import type { UserProvisioner } from '~server/auth/adapter'
import { setRoles } from '~server/authz/roles'
import { seedApprovedBusiness } from '~server/business/seed'
import { verifyCustomer } from '~server/customers/changes'
import { customerOfUser } from '~server/customers/customers'
import { PERSONA_PASSWORD, personaTotpSecret } from '~server/demo/credentials'
import { ensurePlatformAccounts } from '~server/ledger/accounts'
import { WATCHED_COUNTERPARTIES } from '~server/providers/screening/mock'
import { MOCK_COUNTERPARTIES } from '~server/providers/travelRule/mock'
import { addDestination } from '~server/transfers/destinations'

import { withTx, type Db, type Executor } from './client'
import {
  assets,
  instruments,
  systemSwitches,
  withdrawalDestinations,
} from './schema'

/**
 * Writes the reference data the rest of the schema points at: assets,
 * instruments, the platform's ledger accounts and the system switches.
 * Safe to run again: existing rows are updated in place. It adds no
 * customers and no balances.
 */
export async function seedReferenceData(db: Executor) {
  await db
    .insert(assets)
    .values(
      Object.values(ASSETS).map(({ code, kind, name, scale }) => ({
        code,
        kind,
        name,
        scale,
      }))
    )
    .onConflictDoUpdate({
      target: assets.code,
      set: {
        kind: sql`excluded.kind`,
        name: sql`excluded.name`,
        scale: sql`excluded.scale`,
      },
    })

  await db
    .insert(instruments)
    .values(
      Object.values(INSTRUMENTS).map((instrument) => ({
        symbol: instrument.symbol,
        name: instrument.name,
        baseAsset: instrument.baseAsset,
        quoteAsset: instrument.quoteAsset,
        priceScale: instrument.priceScale,
      }))
    )
    .onConflictDoUpdate({
      target: instruments.symbol,
      set: {
        name: sql`excluded.name`,
        baseAsset: sql`excluded.base_asset`,
        quoteAsset: sql`excluded.quote_asset`,
        priceScale: sql`excluded.price_scale`,
      },
    })

  await ensurePlatformAccounts(db)

  // The emergency stop starts off. An existing row is left as it is:
  // a seed must never undo what an operator set.
  await db
    .insert(systemSwitches)
    .values({ key: OUTBOX_PAUSED_SWITCH, value: false })
    .onConflictDoNothing()
}

/**
 * Creates the demo personas (src/domain/demo/personas.ts) with their
 * roles and their public credentials (src/server/demo/credentials.ts),
 * or puts existing ones back in line. Safe to run again: the same
 * input gives the same users, and a run that finds everything in place
 * writes nothing new.
 *
 * A persona that starts without an authenticator keeps whatever second
 * factor it has, so trying the enrolment by hand survives a re-seed.
 * The same goes for identity: a persona that starts verified is
 * verified here, once, and one that starts unverified is left as it
 * is, so walking through onboarding by hand survives a re-seed too.
 *
 * `now` is when a persona that starts verified was verified. The demo
 * world passes a moment before its history starts.
 */
export async function seedPersonas(
  db: Db,
  provision: UserProvisioner,
  personas: readonly Persona[] = PERSONAS,
  now: Date = new Date()
) {
  for (const persona of personas) {
    await withTx(db, async (tx) => {
      await provision(tx, {
        id: persona.id,
        email: persona.email,
        name: persona.name,
        password: PERSONA_PASSWORD,
        ...(persona.authenticator
          ? { totpSecret: personaTotpSecret(persona) }
          : {}),
      })
      await setRoles(tx, {
        userId: persona.id,
        roles: persona.roles,
        grantedBy: 'system',
      })
      if (persona.verified) {
        // The role above opened the customer record. Verifying is a
        // no-op the second time: the first time and its audit row stay.
        const customer = await customerOfUser(tx, persona.id)
        if (!customer) {
          throw new Error(
            `${persona.name} is marked verified and has no customer record. Only a persona with the customer role can be verified.`
          )
        }
        if (persona.business) {
          await seedApprovedBusiness(tx, {
            customer,
            applicantName: persona.name,
            at: now,
          })
        } else {
          await verifyCustomer(tx, {
            customerId: customer.id,
            actor: { type: 'system' },
            at: now,
          })
        }
      }
    })
  }
}

/**
 * The addresses a persona who can move money starts with, ready to
 * send ACUSD to, with no cool-off to wait out. Both are made up: one
 * the mock screening provider clears, and one on its watch list, which
 * it holds for a person in ops. The first is the persona's own wallet.
 * The second is their account at a made-up exchange, so a send to it
 * also waits for that exchange to take the Travel Rule details.
 */
export const PERSONA_ADDRESSES = [
  {
    label: 'Demo wallet',
    address: '0x600d000000000000000000000000000000000001',
    details: {
      heldBy: 'self_hosted',
      providerId: null,
      recipient: 'self',
      recipientName: null,
    },
  },
  {
    label: 'Watched wallet',
    address: WATCHED_COUNTERPARTIES.find(
      (entry) => entry.kind === 'chain_address'
    )!.reference,
    details: {
      heldBy: 'provider',
      providerId: MOCK_COUNTERPARTIES[0].id,
      recipient: 'self',
      recipientName: null,
    },
  },
] as const

/**
 * Gives each verified customer persona the addresses above, so a send
 * on chain, and one that screening holds, can be tried at once. Safe to
 * run again: an address the persona has, or had and removed, is left as
 * it is, so removing one by hand survives a re-seed. Run it after
 * seedPersonas.
 */
export async function seedPersonaAddresses(
  db: Db,
  personas: readonly Persona[] = PERSONAS,
  now: Date = new Date()
) {
  for (const persona of personas) {
    if (!persona.verified) continue
    await withTx(db, async (tx) => {
      const customer = await customerOfUser(tx, persona.id)
      if (!customer) return
      for (const { label, address, details } of PERSONA_ADDRESSES) {
        const [known] = await tx
          .select({ id: withdrawalDestinations.id })
          .from(withdrawalDestinations)
          .where(
            and(
              eq(withdrawalDestinations.customerId, customer.id),
              eq(withdrawalDestinations.address, address)
            )
          )
          .limit(1)
        if (known) continue
        await addDestination(tx, {
          customerId: customer.id,
          label,
          address,
          details,
          actor: { type: 'system' },
          now,
          coolOffHours: 0,
        })
      }
    })
  }
}
