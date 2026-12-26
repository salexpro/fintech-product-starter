import AxeBuilder from '@axe-core/playwright'
import { base32 } from '@better-auth/utils/base32'
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test'
import { randomUUID } from 'node:crypto'

import { otherTourMessage } from '~domain/demo/journeys'
import {
  DEMO_BUDGET_COPY,
  DEMO_WEBHOOK_URL,
  DEMO_WRITE_BUDGET,
} from '~domain/demo/limits'
import { SIGNED_OUT_LINE } from '~components/demo/landing'
import { TOUR, TOUR_TITLE } from '~components/demo/tour'
import { SESSION_COOKIE_NAMES } from '~lib/auth/session-cookie'
import { totpCode, totpStep } from '~server/auth/better-auth/totp'
import { PERSONA_PASSWORD } from '~server/demo/credentials'

import { AXE_RULES } from '../support/axe'
import { BACKGROUND, choose, statusOf } from '../support/flows'
import { persona } from '../support/personas'
import { cronSecret } from '../support/settings'

/**
 * Demo mode, as a visitor to the public demo meets it: the app built
 * and started with DEMO_MODE on, and a world built by one call to the
 * reset route (playwright.demo.config.ts). Nothing here signs in
 * through the form or reads the database: a visitor has neither.
 *
 * The demo counts writes and sign-ins per network address, and every
 * request here comes from this machine. Each visitor sends its own
 * made-up address in x-forwarded-for, as the platform's proxy would, so
 * that the budget one test spends is not another's. The addresses are
 * IPv6, from the range kept for documentation, which no real network
 * uses.
 *
 * An address is used once in a run. The counts outlive a test, and a
 * reset keeps them, so a retry that came back to an address an earlier
 * test used could find its sign-ins spent. A retry runs in a new worker
 * and the counter below starts again there, so the worker's index is
 * part of the address. Both go in the first 64 bits, which is what the
 * limits count an IPv6 address by.
 */

let lastVisitor = 0
const opened: BrowserContext[] = []

/** A browser window with an address of its own. */
async function visitor(browser: Browser): Promise<BrowserContext> {
  lastVisitor += 1
  const worker = test.info().workerIndex.toString(16)
  const context = await browser.newContext({
    extraHTTPHeaders: {
      'x-forwarded-for': `2001:db8:${worker}:${lastVisitor.toString(16)}::1`,
    },
  })
  opened.push(context)
  return context
}

test.afterEach(async () => {
  for (const context of opened.splice(0)) await context.close()
})

/** Picks a person on /demo and waits until the app has taken them in. */
async function continueAs(page: Page, firstName: string) {
  await page.goto('/demo')
  await pick(page, firstName)
}

/**
 * Goes back to /demo by the banner's link, as the README's tour says,
 * and goes on as someone else.
 */
async function switchTo(page: Page, firstName: string) {
  await page
    .getByRole('complementary', { name: 'Demo' })
    .getByRole('link', { name: 'Switch person' })
    .click()
  await expect(page).toHaveURL(/\/demo$/)
  await pick(page, firstName)
}

async function pick(page: Page, firstName: string) {
  await page
    .getByRole('button', { name: `Continue as ${firstName}`, exact: true })
    .click()
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
}

/**
 * Sets up an authenticator app on the Security page, as a visitor who
 * started as a new customer. Their own app reads the key: here, the test
 * works out the codes from it as an app would, and returns how.
 */
async function setUpAuthenticator(page: Page) {
  await page.goto('/app/settings/security')
  await page
    .getByRole('button', { name: 'Set up an authenticator app' })
    .click()
  const key = await page.getByLabel('Setup key', { exact: true }).textContent()
  const secret = base32.decode((key ?? '').replace(/\s/g, '').toUpperCase())
  await page
    .getByRole('textbox', { name: 'Authenticator code' })
    .fill(await totpCode(secret, totpStep(new Date())))
  await expect(page.getByText('On', { exact: true })).toBeVisible()
  return secret
}

test.describe('the demo', () => {
  test('shows the banner, and takes a visitor in as the person they pick', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await page.goto('/demo')
    await expect(
      page.getByRole('complementary', { name: 'Demo' })
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { level: 1, name: 'Try the demo' })
    ).toBeVisible()

    await continueAs(page, 'Jordan')
    await expect(page).toHaveURL(/\/app$/)
    await expect(
      page.getByRole('heading', { level: 1, name: 'Hello, Jordan' })
    ).toBeVisible()

    // Staff land in the console, where the banner still leads back
    await switchTo(page, 'Riley')
    await expect(page).toHaveURL(/\/ops$/)
    await expect(
      page
        .getByRole('complementary', { name: 'Demo' })
        .getByRole('link', { name: 'Switch person' })
    ).toBeVisible()
  })

  test("starts a page with the skip link, ahead of the banner's own link", async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await continueAs(page, 'Morgan')
    // A fresh load, so the Tab key starts from the top of the page
    await page.goto('/ops/users')
    await expect(
      page.getByRole('heading', { level: 1, name: 'Users' })
    ).toBeVisible()
    await page.waitForLoadState('networkidle')
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)

    // The banner and the authenticator bar are on the page in demo mode
    // only, and the journeys run without them, so the checks run here
    // too. One rule is left to the journeys. The bar sticks to the
    // bottom of the window, and axe measures the checkboxes behind it
    // as the bar cuts them. The same ones pass with nothing over them.
    const { violations } = await new AxeBuilder({ page })
      .withTags(AXE_RULES)
      .disableRules(['target-size'])
      .analyze()
    expect(
      violations.flatMap((violation) =>
        violation.nodes.map(
          (node) =>
            `${violation.id}: ${violation.help} at ${node.target.join(' ')}`
        )
      )
    ).toEqual([])

    await page.keyboard.press('Tab')
    const skip = page.getByRole('link', { name: 'Skip to the content' })
    await expect(skip).toBeFocused()
    await expect(skip).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/ops\/users#main$/)
  })

  test('offers the code inside the step-up dialog, and the code passes', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await continueAs(page, 'Jordan')

    await page.goto('/app/withdraw')
    await page.getByRole('textbox', { name: 'Amount' }).fill('10.00')
    await page.getByRole('combobox', { name: 'To' }).click()
    await page.getByRole('option', { name: /^Everyday checking/ }).click()
    await page.getByRole('button', { name: 'Withdraw', exact: true }).click()

    const dialog = page.getByRole('dialog', { name: 'Verify it is you' })
    await expect(dialog.getByText('Demo authenticator')).toBeVisible()
    await dialog.getByRole('button', { name: 'Use this code' }).click()
    await expect(
      dialog.getByRole('textbox', { name: 'Authenticator code' })
    ).toHaveValue(/^\d{6}$/)
    await dialog.getByRole('button', { name: 'Verify', exact: true }).click()

    // The withdrawal was made, behind the code the demo offered
    await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
    await expect(dialog).toBeHidden()
  })

  test('starts a new customer at onboarding, who can set up an authenticator app', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await page.goto('/demo')
    await page
      .getByRole('button', { name: 'Start as a new customer', exact: true })
      .click()
    await expect(page).toHaveURL(/\/app\/onboarding$/)
    await expect(
      page.getByRole('heading', { level: 1, name: 'Verify your identity' })
    ).toBeVisible()

    await setUpAuthenticator(page)
  })

  test('a persona cannot add a passkey', async ({ browser }) => {
    const page = await (await visitor(browser)).newPage()
    await continueAs(page, 'Jordan')
    await page.goto('/app/settings/security')
    await expect(page.getByText(/none of them has a passkey/)).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Add a passkey' })
    ).toHaveCount(0)

    // Nor past the screen
    const response = await page.request.post('/api/v1/me/passkeys/options', {
      headers: { 'Idempotency-Key': randomUUID() },
    })
    expect(response.status()).toBe(403)
    const problem = (await response.json()) as { code: string }
    expect(problem.code).toBe('DEMO_PERSON_FIXED')
    // And there is no sign-in with one
    const signIn = await page.request.get(
      '/api/auth/passkey/generate-authenticate-options'
    )
    expect(signIn.status()).toBe(404)
  })

  test('a new customer can add a passkey, and verify with it', async ({
    browser,
  }) => {
    const context = await visitor(browser)
    await context.credentials.install()
    const page = await context.newPage()
    await page.goto('/demo')
    await page
      .getByRole('button', { name: 'Start as a new customer', exact: true })
      .click()
    await expect(page).toHaveURL(/\/app\/onboarding$/)
    const secret = await setUpAuthenticator(page)
    await expect(
      page.getByText(/The demo forgets this passkey tonight/)
    ).toBeVisible()

    const dialog = page.getByRole('dialog', { name: 'Verify it is you' })
    await page.getByRole('button', { name: 'Add a passkey' }).click()
    await dialog
      .getByRole('textbox', { name: 'Authenticator code' })
      .fill(await totpCode(secret, totpStep(new Date())))
    await expect(
      page.getByRole('main').getByText(/^Your passkey was added\. Use it/)
    ).toBeVisible()

    // Its name is a choice from a list
    await page.getByRole('button', { name: 'Rename Passkey' }).click()
    await page.getByRole('combobox', { name: 'Name' }).click()
    await page.getByRole('option', { name: 'My laptop' }).click()
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('listitem')).toContainText('My laptop')

    await page.getByRole('button', { name: 'Sign out other sessions' }).click()
    await dialog.getByRole('button', { name: 'Use a passkey' }).click()
    await expect(
      page.getByText('There were no other sessions. This one stays signed in.')
    ).toBeVisible()
  })

  test('takes a visitor through a business application, which only their own browser can approve as Riley', async ({
    browser,
  }) => {
    const mine = await (await visitor(browser)).newPage()
    await mine.goto('/demo')
    await mine
      .getByRole('button', { name: 'Start as a business', exact: true })
      .click()
    await expect(mine).toHaveURL(/\/app\/business$/)

    await choose(mine, 'Company', 'Example Bakery Lda')
    await mine.getByRole('button', { name: 'Next', exact: true }).click()
    await choose(mine, 'Country you live in', 'Portugal')
    await choose(mine, 'Why you may act for the business', 'I am a director')
    await choose(mine, 'Your share', '100%')
    await choose(
      mine,
      'Do you hold, or have you held, a senior public office?',
      'No'
    )
    await mine.getByRole('button', { name: 'Next', exact: true }).click()
    await mine.getByRole('button', { name: 'Send for checking' }).click()
    await expect(
      mine.getByRole('heading', {
        name: 'A reviewer is looking at your application',
      })
    ).toBeVisible(BACKGROUND)

    await switchTo(mine, 'Riley')
    await mine.goto('/ops/kyb')
    // The world's own waits next to it
    await expect(
      mine.getByRole('link', { name: 'Example Freight GmbH', exact: true })
    ).toBeVisible()
    await mine
      .getByRole('link', { name: 'Example Bakery Lda', exact: true })
      .click()
    await expect(mine).toHaveURL(/\/ops\/kyb\/[\w-]+$/)
    const review = new URL(mine.url()).pathname

    const theirs = await (await visitor(browser)).newPage()
    await continueAs(theirs, 'Riley')
    await theirs.goto(review)
    await expect(theirs.getByRole('button', { name: 'Approve' })).toBeDisabled()
    await expect(theirs.getByText(otherTourMessage('Riley'))).toBeVisible()

    await mine.getByRole('button', { name: 'Approve' }).click()
    await mine
      .getByRole('dialog', { name: 'Approve this business?' })
      .getByRole('button', { name: 'Approve' })
      .click()
    await expect(statusOf(mine)).toHaveText('Approved')
  })

  test('shows what an approved business has: its record, and money it can move', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await continueAs(page, 'Dana')
    await page.getByRole('link', { name: 'Example Bakery Lda' }).click()
    await expect(
      page.getByRole('heading', { name: 'Your business is verified' })
    ).toBeVisible()
    await expect(page.getByText('Marta Sol')).toBeVisible()

    await page.goto('/app/withdraw')
    await page.getByRole('textbox', { name: 'Amount' }).fill('10.00')
    await page.getByRole('combobox', { name: 'To' }).click()
    await page.getByRole('option', { name: /^Everyday checking/ }).click()
    await page.getByRole('button', { name: 'Withdraw', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Verify it is you' })
    await dialog.getByRole('button', { name: 'Use this code' }).click()
    await dialog.getByRole('button', { name: 'Verify', exact: true }).click()
    await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
  })

  test('has no password form: the sign-in page points to /demo, and its endpoint is not there', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await page.goto('/sign-in')
    await expect(page.getByRole('textbox', { name: 'Email' })).toBeHidden()
    await page.getByRole('link', { name: 'Go to the demo page' }).click()
    await expect(page).toHaveURL(/\/demo$/)

    // Not served at all, a demo person's public password included
    const response = await page.request.post('/api/auth/sign-in/email', {
      data: { email: persona('jordan').email, password: PERSONA_PASSWORD },
    })
    expect(response.status()).toBe(404)
    expect(response.headers()['set-cookie']).toBeUndefined()
  })

  test('refuses an amount past a demo cap, under the field', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await continueAs(page, 'Jordan')

    await page.goto('/app/deposit')
    const amount = page.getByRole('textbox', { name: 'Amount' })
    // The hint names the demo's cap, not the product's limit
    await expect(amount).toHaveAccessibleDescription(
      /From \$1\.00 to \$5,000\.00 per deposit in the demo\./
    )
    await amount.fill('5000.01')
    await page.getByRole('combobox', { name: 'From' }).click()
    await page.getByRole('option', { name: /^Everyday checking/ }).click()
    await page.getByRole('button', { name: 'Deposit', exact: true }).click()

    await expect(amount).toHaveAccessibleDescription(
      /In the demo, a deposit is at most \$5,000\.00\./
    )
    await expect(page).toHaveURL(/\/app\/deposit$/)
  })

  test('refuses a visit past its write budget, with its own message', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await continueAs(page, 'Jordan')

    // The budget counts every write, a refused one too. These are
    // refused for their empty bodies, spread over two routes so that
    // neither route's own limit is reached first.
    const { limit } = DEMO_WRITE_BUDGET.perSession
    const write = (index: number) =>
      page.request.post(
        index % 2 === 0 ? '/api/v1/deposits' : '/api/v1/conversions',
        { headers: { 'Idempotency-Key': randomUUID() }, data: {} }
      )
    for (let index = 0; index < limit; index += 1) {
      const response = await write(index)
      expect(response.status(), `write ${index + 1}`).toBe(422)
    }
    const refused = await write(limit)
    expect(refused.status()).toBe(429)
    const problem = (await refused.json()) as { code: string; detail: string }
    expect(problem.code).toBe('DEMO_SESSION_RATE_LIMITED')
    expect(problem.detail).toBe(DEMO_BUDGET_COPY.session)

    // And the form says so
    await page.goto('/app/deposit')
    await page.getByRole('textbox', { name: 'Amount' }).fill('10.00')
    await page.getByRole('combobox', { name: 'From' }).click()
    await page.getByRole('option', { name: /^Everyday checking/ }).click()
    await page.getByRole('button', { name: 'Deposit', exact: true }).click()
    await expect(page.getByText(DEMO_BUDGET_COPY.session)).toBeVisible()
  })

  // Last: it builds the world again for everyone
  test("keeps each visitor's tour to their browser: another visitor as Riley cannot release its hold", async ({
    browser,
  }) => {
    const mine = await (await visitor(browser)).newPage()
    const theirs = await (await visitor(browser)).newPage()

    // As Jordan, a withdrawal the mock screening holds: cents that end
    // in 66 (docs/providers/screening.md)
    await continueAs(mine, 'Jordan')
    await mine.goto('/app/withdraw')
    await mine.getByRole('textbox', { name: 'Amount' }).fill('1.66')
    await mine.getByRole('combobox', { name: 'To' }).click()
    await mine.getByRole('option', { name: /^Everyday checking/ }).click()
    await mine.getByRole('button', { name: 'Withdraw', exact: true }).click()
    const sending = mine.getByRole('dialog', { name: 'Verify it is you' })
    await sending.getByRole('button', { name: 'Use this code' }).click()
    await sending.getByRole('button', { name: 'Verify', exact: true }).click()
    await expect(mine).toHaveURL(/\/app\/transfers\/[\w-]+$/)
    const transferId = new URL(mine.url()).pathname.split('/').at(-1)
    await expect(statusOf(mine)).toHaveText('In review', BACKGROUND)

    // The same browser goes on as Riley, by the banner's link, and
    // finds the hold
    await switchTo(mine, 'Riley')
    await mine.goto(`/ops/transfers/${transferId}`)
    await mine.getByRole('link', { name: 'Open the hold' }).click()
    await expect(mine).toHaveURL(/\/ops\/holds\/[\w-]+$/)
    const hold = new URL(mine.url()).pathname

    // Another visitor, as Riley in a browser of their own, sees the hold
    // and why they cannot decide it. The world's hold stays open to them.
    await continueAs(theirs, 'Riley')
    await theirs.goto(hold)
    await expect(theirs.getByRole('button', { name: 'Release' })).toBeDisabled()
    await expect(theirs.getByText(otherTourMessage('Riley'))).toBeVisible()
    await theirs.goto('/ops/holds')
    await theirs.getByRole('link', { name: '$640.66', exact: true }).click()
    // Two people decide on that one
    await expect(
      theirs.getByRole('button', { name: 'Ask to release' })
    ).toBeEnabled()

    // The browser that made it releases it
    await mine.reload()
    await mine.getByRole('button', { name: 'Release' }).click()
    const releasing = mine.getByRole('dialog', { name: 'Verify it is you' })
    await releasing.getByRole('button', { name: 'Use this code' }).click()
    await releasing.getByRole('button', { name: 'Verify', exact: true }).click()
    await expect(statusOf(mine)).toHaveText('Released', BACKGROUND)
  })

  test('takes a visitor through the tour by its own links: held, released, exchanged, then settled', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    const useCode = async () => {
      const dialog = page.getByRole('dialog', { name: 'Verify it is you' })
      await dialog.getByRole('button', { name: 'Use this code' }).click()
      await dialog.getByRole('button', { name: 'Verify', exact: true }).click()
    }
    const tour = page.getByRole('region', { name: TOUR_TITLE })
    /** Opens a step from the page, by the link a visitor reads there. */
    const openStep = async (index: number) => {
      const { href } = TOUR[index]
      await tour
        .getByRole('list')
        .first()
        .getByRole('listitem')
        .nth(index)
        .getByRole('link')
        .click()
      await expect(page).toHaveURL(new RegExp(`${href}$`))
    }
    const backToTour = async () => {
      await page
        .getByRole('complementary', { name: 'Demo' })
        .getByRole('link', { name: 'Switch person' })
        .click()
      await expect(page).toHaveURL(/\/demo$/)
    }

    await page.goto('/demo')
    await openStep(0)
    // Who receives is a choice from a list too, and not typed
    await choose(page, 'Who receives the money?', 'Another person')
    await expect(
      page.getByRole('combobox', { name: 'Their full name' })
    ).toBeVisible()
    await page.getByRole('radio', { name: /^To an address/ }).check()
    await page.getByRole('textbox', { name: 'Amount' }).fill('25.00')
    await page.getByRole('combobox', { name: 'To', exact: true }).click()
    await page.getByRole('option', { name: /^Watched wallet/ }).click()
    await page.getByRole('button', { name: 'Withdraw', exact: true }).click()
    await useCode()
    await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
    const id = new URL(page.url()).pathname.split('/').at(-1)
    await expect(statusOf(page)).toHaveText('In review', BACKGROUND)

    await backToTour()
    await openStep(1)
    await page.getByRole('link', { name: '25.00 ACUSD' }).click()
    await page.getByRole('button', { name: 'Release' }).click()
    await useCode()
    await expect(statusOf(page)).toHaveText('Released', BACKGROUND)

    // As the step says: under All, the newest
    await backToTour()
    await openStep(2)
    await choose(page, 'State', 'All')
    await page.getByRole('link', { name: '25.00 ACUSD' }).first().click()
    await expect(page).toHaveURL(new RegExp(`/ops/travel-rule/${id}$`))
    await expect(page.getByText('Harbor Demo Exchange').first()).toBeVisible()
    await expect(statusOf(page)).toHaveText('Satisfied', BACKGROUND)

    await backToTour()
    await openStep(3)
    await page.getByText('All', { exact: true }).click()
    await page.getByRole('link', { name: '25.00 ACUSD' }).first().click()
    await expect(page).toHaveURL(new RegExp(`/ops/transfers/${id}$`))
    await expect(
      page.getByRole('heading', { name: 'Withdrawal locked' })
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Withdrawal settled' })
    ).toBeVisible(BACKGROUND)

    // The world's own record waits for anyone
    await page.goto('/ops/travel-rule')
    await page.getByRole('link', { name: '85.00 ACUSD' }).click()
    await expect(page.getByText('Mara Lind').first()).toBeVisible()
    await expect(page.getByRole('button', { name: 'Approve' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Ask again' })).toBeDisabled()
  })

  /** Enters the code the demo offers, and approves the open request. */
  const enterCode = async (page: Page) => {
    const dialog = page.getByRole('dialog', { name: 'Verify it is you' })
    await dialog.getByRole('button', { name: 'Use this code' }).click()
    await dialog.getByRole('button', { name: 'Verify', exact: true }).click()
  }
  const approveRequest = async (page: Page) => {
    await page.getByRole('button', { name: 'Approve' }).click()
    await page
      .getByRole('dialog', { name: 'Approve this request?' })
      .getByRole('button', { name: 'Approve' })
      .click()
    await enterCode(page)
    await expect(statusOf(page)).toHaveText('Approved', BACKGROUND)
  }

  test('has a request that waits: Morgan asked, and Riley approves it', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await continueAs(page, 'Riley')
    await page.goto('/ops/approvals')
    await page
      .getByRole('link', { name: 'Mark failed: a parked withdrawal' })
      .click()
    await expect(page.getByText('Morgan Diaz').first()).toBeVisible()
    await expect(page.getByText('120.17 ACUSD')).toBeVisible()
    await approveRequest(page)
    await page.getByRole('link', { name: 'Open the transfer' }).click()
    await expect(statusOf(page)).toHaveText('Failed')
  })

  test('takes two people from 100.00 on, and the visitor plays both', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    // Jordan sends, Riley asks, Morgan approves
    await continueAs(page, 'Jordan')
    await page.goto('/app/withdraw')
    await page.getByRole('radio', { name: /^To an address/ }).check()
    await page.getByRole('textbox', { name: 'Amount' }).fill('100.00')
    await page.getByRole('combobox', { name: 'To', exact: true }).click()
    await page.getByRole('option', { name: /^Watched wallet/ }).click()
    await page.getByRole('button', { name: 'Withdraw', exact: true }).click()
    await enterCode(page)
    await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
    await expect(statusOf(page)).toHaveText('In review', BACKGROUND)

    await switchTo(page, 'Riley')
    await page.goto('/ops/holds')
    await page.getByRole('link', { name: '100.00 ACUSD' }).click()
    await page.getByRole('button', { name: 'Ask to release' }).click()
    await enterCode(page)
    await expect(
      page.getByText(/^Asked\. Nothing has changed/).first()
    ).toBeVisible()
    await expect(statusOf(page)).toHaveText('Open')

    await switchTo(page, 'Morgan')
    await page.goto('/ops/approvals')
    await page.getByRole('link', { name: 'Release a hold' }).click()
    await approveRequest(page)
    await page.getByRole('link', { name: 'Open the hold' }).click()
    await expect(statusOf(page)).toHaveText('Released')
  })

  test("shows the world's webhook endpoint, a retry, and what the sink received with its signature checked", async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await continueAs(page, 'Morgan')
    await page.goto('/ops/integrations')

    // In the demo the URL of a new endpoint is the sink's, and fixed
    await expect(page.getByRole('textbox', { name: 'URL' })).toHaveValue(
      DEMO_WEBHOOK_URL
    )
    await expect(page.getByRole('textbox', { name: 'URL' })).not.toBeEditable()

    await page
      .getByRole('table', { name: 'Webhook endpoints, newest first' })
      .getByRole('link', { name: DEMO_WEBHOOK_URL })
      .click()
    await expect(
      page.getByRole('heading', { level: 1, name: 'webhook-sink.example.org' })
    ).toBeVisible()

    // Every delivery of the world got through, a returned deposit's on
    // its second try, after the sink's 503
    const deliveries = page.getByRole('table', {
      name: 'Deliveries, newest first',
    })
    const delivered = deliveries
      .getByRole('row')
      .filter({ hasText: 'Delivered' })
    await expect(delivered.first()).toBeVisible()
    expect(await delivered.count()).toBeGreaterThanOrEqual(3)
    await deliveries
      .getByRole('row')
      .filter({ hasText: '2 of 8' })
      .first()
      .getByRole('link', { name: 'A transfer was returned' })
      .click()

    await expect(
      page.getByText('The endpoint answered with an error (503)')
    ).toBeVisible()
    await expect(page.getByText('Delivered (200)')).toBeVisible()
    await expect(
      page.getByRole('heading', { name: "What the demo's sink received" })
    ).toBeVisible()
    await expect(
      page.getByText('Signature checked', { exact: true })
    ).toHaveCount(2)
    await expect(
      page.getByText(/^The sink answered 503, as it does/)
    ).toBeVisible()
    await expect(page.getByText('The sink answered 200.')).toBeVisible()
    await expect(
      page.getByText('"type":"transfer.returned"').first()
    ).toBeVisible()
  })

  test('opens the day that agrees with the bank, then accepts a bank fee with a code', async ({
    browser,
  }) => {
    const page = await (await visitor(browser)).newPage()
    await continueAs(page, 'Morgan')
    /** The page as it stands has nothing axe finds (see the test above). */
    const expectNoViolations = async () => {
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
      const { violations } = await new AxeBuilder({ page })
        .withTags(AXE_RULES)
        .disableRules(['target-size'])
        .analyze()
      expect(violations.map(({ id, help }) => `${id}: ${help}`)).toEqual([])
    }

    await page.goto('/ops/reconciliation')
    const days = page.getByRole('table', { name: /^Days of the bank account/ })
    // The newest first. The day before the breaks agrees, as every day of
    // the three months before it
    const agrees = days.getByRole('row').filter({ hasText: 'Agrees' }).first()
    await expect(agrees).toBeVisible()
    await expectNoViolations()
    await agrees.getByRole('link').click()
    await expect(
      page.getByText('The bank and the ledger agree, to the cent.')
    ).toBeVisible()
    await expect(
      page.getByRole('table', { name: /^Lines of the statement/ })
    ).toContainText('+$600.00')
    await expectNoViolations()

    // Elena Ruiz's deposit of $310.18, of which the bank kept $1.00
    await page.getByRole('link', { name: 'All days' }).click()
    await page.getByRole('tab', { name: 'Breaks' }).click()
    await page.getByRole('link', { name: 'Amounts differ' }).click()
    await expect(
      page.getByRole('heading', { level: 1, name: /^Amounts differ/ })
    ).toBeVisible()
    await expect(page.getByText('+$309.18')).toBeVisible()
    await expect(page.getByText('+$310.18')).toBeVisible()
    await expectNoViolations()

    await page.getByRole('button', { name: 'Accept as a bank fee' }).click()
    await page
      .getByRole('dialog', { name: 'Accept it as a bank fee?' })
      .getByRole('button', { name: 'Accept as a bank fee' })
      .click()
    const verify = page.getByRole('dialog', { name: 'Verify it is you' })
    await expect(
      verify.getByText('to end a reconciliation break')
    ).toBeVisible()
    await verify.getByRole('button', { name: 'Use this code' }).click()
    await verify.getByRole('button', { name: 'Verify', exact: true }).click()
    await expect(statusOf(page)).toHaveText('Resolved')
    await expect(
      page
        .getByRole('region', { name: 'What to do' })
        .getByText('Accepted as a bank fee. Nothing was booked.')
    ).toBeVisible()
  })

  test('signs a visitor out on a reset, and /demo says the demo started fresh', async ({
    browser,
    request,
  }) => {
    const context = await visitor(browser)
    const signedIn = await context.newPage()
    await continueAs(signedIn, 'Jordan')
    // No page of the app stays open through the reset. An open page
    // asks the server again by itself, as the demo authenticator panel
    // does every 30 seconds. After the reset that request finds no
    // session, and the auth provider clears the cookie, so the visit
    // below would meet the proxy and not the layout.
    await signedIn.close()

    const reset = await request.post('/api/cron/demo-reset?force=true', {
      headers: { authorization: `Bearer ${cronSecret}` },
    })
    expect(reset.status(), await reset.text()).toBe(200)
    expect(((await reset.json()) as { status: string }).status).toBe('reset')

    // The session the visitor held is gone with the old world, and the
    // browser still holds its cookie. The area's layout sends them to
    // /demo, with its own start as where they were going.
    const cookies = await context.cookies()
    expect(
      cookies.some(({ name }) =>
        (SESSION_COOKIE_NAMES as readonly string[]).includes(name)
      )
    ).toBe(true)
    const page = await context.newPage()
    await page.goto('/app/transfers')
    await expect(page).toHaveURL(/\/demo\?next=%2Fapp$/)
    await expect(page.getByText(SIGNED_OUT_LINE)).toBeVisible()

    // Picking Jordan again carries on there
    await page
      .getByRole('button', { name: 'Continue as Jordan', exact: true })
      .click()
    await expect(page).toHaveURL(/\/app$/)
    await expect(
      page.getByRole('heading', { level: 1, name: 'Hello, Jordan' })
    ).toBeVisible()
  })
})
