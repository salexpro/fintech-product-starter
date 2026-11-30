import 'server-only'

import { and, eq, sql } from 'drizzle-orm'

import type { Role } from '~domain/authz/roles'
import { ASSETS, INSTRUMENTS } from '~domain/money/assets'
import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import type { UserProvisioner } from '~server/auth/adapter'
import { setRoles } from '~server/authz/roles'
import { verifyCustomer } from '~server/customers/changes'
import { customerOfUser } from '~server/customers/customers'
import { ensurePlatformAccounts } from '~server/ledger/accounts'
import { WATCHED_COUNTERPARTIES } from '~server/providers/screening/mock'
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
 * The people of the demo. All five are made up, and so are their
 * credentials: one public password, and authenticator secrets anyone
 * can work out from this file. They exist so that every role can be
 * tried on a laptop. Never seed them into a database that holds real
 * accounts.
 */
export interface Persona {
  /** Short name, for `pnpm persona:code <key>`. */
  key: string
  id: string
  name: string
  email: string
  roles: readonly Role[]
  /** Whether the persona starts with an authenticator app set up. */
  authenticator: boolean
  /**
   * Whether the persona starts with their identity verified. Only a
   * customer can be: staff have no customer record to verify.
   */
  verified: boolean
  about: string
}

export const PERSONAS: readonly Persona[] = [
  {
    key: 'jordan',
    id: 'persona_jordan_lee',
    name: 'Jordan Lee',
    email: 'jordan.lee@example.org',
    roles: ['customer'],
    authenticator: true,
    verified: true,
    about:
      'A customer with a verified identity and an authenticator app, who can move money',
  },
  {
    key: 'sam',
    id: 'persona_sam_patel',
    name: 'Sam Patel',
    email: 'sam.patel@example.org',
    roles: ['customer'],
    authenticator: false,
    verified: false,
    about:
      'A new customer who has not verified their identity or set up a second factor',
  },
  {
    key: 'riley',
    id: 'persona_riley_chen',
    name: 'Riley Chen',
    email: 'riley.chen@example.org',
    roles: ['ops_reviewer'],
    authenticator: true,
    verified: false,
    about: 'Ops staff who review',
  },
  {
    key: 'morgan',
    id: 'persona_morgan_diaz',
    name: 'Morgan Diaz',
    email: 'morgan.diaz@example.org',
    roles: ['ops_admin'],
    authenticator: true,
    verified: false,
    about: 'Ops staff who can also change roles',
  },
  {
    key: 'avery',
    id: 'persona_avery_kim',
    name: 'Avery Kim',
    email: 'avery.kim@example.org',
    roles: ['auditor'],
    authenticator: true,
    verified: false,
    about: 'An auditor with read-only access',
  },
]

/** The password of every persona. Public on purpose. */
export const PERSONA_PASSWORD = 'demo-demo-demo-demo'

/** The authenticator secret of a persona. Public on purpose. */
export function personaTotpSecret(persona: Pick<Persona, 'key'>): string {
  return `demo-authenticator-${persona.key}`
}

/**
 * Creates the personas with their roles, or puts existing ones back in
 * line. Safe to run again: the same input gives the same users, and a
 * run that finds everything in place writes nothing new.
 *
 * A persona that starts without an authenticator keeps whatever second
 * factor it has, so trying the enrolment by hand survives a re-seed.
 * The same goes for identity: a persona that starts verified is
 * verified here, once, and one that starts unverified is left as it
 * is, so walking through onboarding by hand survives a re-seed too.
 */
export async function seedPersonas(
  db: Db,
  provision: UserProvisioner,
  personas: readonly Persona[] = PERSONAS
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
        await verifyCustomer(tx, {
          customerId: customer.id,
          actor: { type: 'system' },
        })
      }
    })
  }
}

/**
 * The addresses a persona who can move money starts with, ready to
 * send ACUSD to, with no cool-off to wait out. Both are made up: one
 * the mock screening provider clears, and one on its watch list, which
 * it holds for a person in ops.
 */
export const PERSONA_ADDRESSES = [
  {
    label: 'Demo wallet',
    address: '0x600d000000000000000000000000000000000001',
  },
  {
    label: 'Watched wallet',
    address: WATCHED_COUNTERPARTIES.find(
      (entry) => entry.kind === 'chain_address'
    )!.reference,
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
      for (const { label, address } of PERSONA_ADDRESSES) {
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
          actor: { type: 'system' },
          now,
          coolOffHours: 0,
        })
      }
    })
  }
}
