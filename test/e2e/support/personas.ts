import {
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test'

import {
  personaByKey,
  type Persona,
  type PersonaKey,
} from '~domain/demo/personas'
import { totpCode, totpStep } from '~server/auth/better-auth/totp'
import { PERSONA_PASSWORD, personaTotpSecret } from '~server/demo/credentials'

/**
 * Signing in as the demo personas, through the real sign-in form.
 *
 * The password and the authenticator secrets are the public demo
 * values, read from the same server module the seed and
 * `pnpm persona:code` read. The tests import it through
 * test/e2e/tsconfig.json, which swaps `server-only` for an empty module
 * as Next.js does on the server. Nothing here reaches a browser bundle.
 */

export function persona(key: PersonaKey): Persona {
  const found = personaByKey(key)
  if (!found) throw new Error(`No persona ${key}`)
  return found
}

/**
 * The time steps whose codes a persona has used. The server takes a
 * code once for step-up (docs/step-up.md), so each code a test types
 * is a new one. Cleared with the database.
 */
const usedSteps = new Map<PersonaKey, Set<number>>()

/**
 * A code the persona's authenticator app shows, worked out as
 * `pnpm persona:code` does, and one this run has not typed yet. The
 * server takes the code of the step before and after the current one
 * too, for clock drift, so once the current step's code is used, the
 * next step's is. With both used, it waits for the next 30 seconds.
 */
export async function freshCode(key: PersonaKey): Promise<string> {
  const used = usedSteps.get(key) ?? new Set<number>()
  usedSteps.set(key, used)
  const unused = () => {
    const now = totpStep(new Date())
    return [now, now + 1].find((step) => !used.has(step))
  }
  await expect
    .poll(unused, {
      message: `${key} has typed both codes of these 30 seconds`,
      intervals: [1_000],
      timeout: 35_000,
    })
    .toBeDefined()
  const step = unused()!
  used.add(step)
  return totpCode(personaTotpSecret(persona(key)), step)
}

/**
 * Runs one step of the sign-in again while the server says to wait.
 * The sign-in endpoints take three tries in ten seconds from one
 * client, as they would from a person typing.
 */
async function untilNotLimited(page: Page, attempt: () => Promise<void>) {
  const tooMany = page.getByText('Too many tries. Wait a moment.')
  await expect(async () => {
    await attempt()
    await expect(tooMany).toBeHidden({ timeout: 100 })
  }).toPass({ intervals: [2_000, 5_000], timeout: 30_000 })
}

/**
 * Signs in on this page through the form: email and password, then the
 * code for a persona with an authenticator. Ends once the app has
 * taken the person in.
 */
export async function signInOnPage(page: Page, key: PersonaKey) {
  await page.goto('/sign-in')
  await fillSignIn(page, key)
}

/** The parts of the sign-in page the helpers below wait for. */
function signInPage(page: Page) {
  return {
    codeField: page.getByRole('textbox', { name: 'Authenticator code' }),
    // At the top of a desktop and at the bottom of a phone
    signedIn: page.getByRole('navigation', { name: 'Main' }),
    tooMany: page.getByText('Too many tries. Wait a moment.'),
  }
}

/** Sends the email and the password, and waits for the next step. */
async function sendPassword(page: Page, who: Persona) {
  const { codeField, signedIn, tooMany } = signInPage(page)
  await page.getByRole('textbox', { name: 'Email' }).fill(who.email)
  await page.getByRole('textbox', { name: 'Password' }).fill(PERSONA_PASSWORD)
  await untilNotLimited(page, async () => {
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(codeField.or(signedIn).or(tooMany).first()).toBeVisible()
  })
}

/**
 * Fills in the sign-in form the page shows, for a test that came to it
 * on its own way, and ends once the app has taken the person in.
 */
export async function fillSignIn(page: Page, key: PersonaKey) {
  const who = persona(key)
  const { codeField, signedIn, tooMany } = signInPage(page)
  await sendPassword(page, who)
  if (who.authenticator) {
    await untilNotLimited(page, async () => {
      // Six digits send the form by themselves
      await codeField.fill(await freshCode(key))
      await expect(signedIn.or(tooMany).first()).toBeVisible()
    })
  }
  await expect(signedIn).toBeVisible()
}

/**
 * Signs in as far as the code step, for a persona with an
 * authenticator, and stops there.
 */
export async function openCodeStep(page: Page, key: PersonaKey) {
  await page.goto('/sign-in')
  await sendPassword(page, persona(key))
  await expect(signInPage(page).codeField).toBeVisible()
}

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>

/**
 * One sign-in per persona and database. The sign-in form limits a
 * client to three tries in ten seconds, as it would a person, so tests
 * that need the same persona again reuse its session cookie.
 */
const sessions = new Map<PersonaKey, StorageState>()

export async function sessionOf(
  browser: Browser,
  key: PersonaKey
): Promise<StorageState> {
  const known = sessions.get(key)
  if (known) return known
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await signInOnPage(page, key)
    const state = await context.storageState()
    sessions.set(key, state)
    return state
  } finally {
    await context.close()
  }
}

/** Forgets the sessions and codes, for a database that starts again. */
export function forgetSessions() {
  sessions.clear()
  usedSteps.clear()
}
