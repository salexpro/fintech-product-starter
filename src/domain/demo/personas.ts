import type { Role } from '~domain/authz/roles'

/**
 * The people of the demo. All six are made up. They exist so that
 * every role can be tried, on a laptop and on the public demo.
 *
 * This file is plain data and safe to show anywhere, the browser
 * included. Their password and authenticator secrets are not here:
 * they are in src/server/demo/credentials.ts, which only the server
 * can import. Never seed the personas into a database that holds real
 * accounts.
 */

/** The short name of each persona, in the order of PERSONAS. */
export const PERSONA_KEYS = [
  'jordan',
  'sam',
  'dana',
  'riley',
  'morgan',
  'avery',
] as const
export type PersonaKey = (typeof PERSONA_KEYS)[number]

export interface Persona {
  /** Short name, for `pnpm persona:code <key>` and the demo page. */
  key: PersonaKey
  id: string
  name: string
  email: string
  roles: readonly Role[]
  /** Whether the persona starts with an authenticator app set up. */
  authenticator: boolean
  /**
   * Whether the persona starts verified, as a person or for a business.
   * Only a customer can be: staff have no customer record to verify.
   */
  verified: boolean
  /** Whether the persona signs in for a business, and not as a person. */
  business: boolean
  /** Who they are, in a few words. */
  about: string
  /**
   * What a visitor finds when they pick this persona on the demo page.
   * One sentence.
   */
  startsWith: string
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
    business: false,
    about:
      'A customer with a verified identity and an authenticator app, who can move money',
    startsWith:
      'Dollars, ACUSD and shares to spend, with a history of deposits, orders and withdrawals.',
  },
  {
    key: 'sam',
    id: 'persona_sam_patel',
    name: 'Sam Patel',
    email: 'sam.patel@example.org',
    roles: ['customer'],
    authenticator: false,
    verified: false,
    business: false,
    about:
      'A new customer who has not verified their identity or set up a second factor',
    startsWith:
      'What a customer sees before onboarding, with no verified identity and no authenticator.',
  },
  {
    key: 'dana',
    id: 'persona_dana_ortiz',
    name: 'Dana Ortiz',
    email: 'dana.ortiz@example.org',
    roles: ['customer'],
    authenticator: true,
    verified: true,
    business: true,
    about:
      'The applicant of a verified business, Example Bakery, with an authenticator app',
    startsWith:
      'A business with dollars to spend, and its record of who owns and controls it.',
  },
  {
    key: 'riley',
    id: 'persona_riley_chen',
    name: 'Riley Chen',
    email: 'riley.chen@example.org',
    roles: ['ops_reviewer'],
    authenticator: true,
    verified: false,
    business: false,
    about: 'Ops staff who review',
    startsWith:
      'An identity application, a business application and a held withdrawal, each to decide.',
  },
  {
    key: 'morgan',
    id: 'persona_morgan_diaz',
    name: 'Morgan Diaz',
    email: 'morgan.diaz@example.org',
    roles: ['ops_admin'],
    authenticator: true,
    verified: false,
    business: false,
    about: 'Ops staff who can also change roles',
    startsWith:
      'The whole console: parked and stuck work, differences with the bank, a dead event and user roles.',
  },
  {
    key: 'avery',
    id: 'persona_avery_kim',
    name: 'Avery Kim',
    email: 'avery.kim@example.org',
    roles: ['auditor'],
    authenticator: true,
    verified: false,
    business: false,
    about: 'An auditor with read-only access',
    startsWith:
      'Every queue, the ledger and the audit log, to read and never to change.',
  },
]

/** The persona with this short name, or undefined for any other value. */
export function personaByKey(key: string): Persona | undefined {
  return PERSONAS.find((persona) => persona.key === key)
}
