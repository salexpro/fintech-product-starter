import {
  expect,
  type APIResponse,
  type Locator,
  type Page,
} from '@playwright/test'
import { randomUUID } from 'node:crypto'

import type { PersonaKey } from '~domain/demo/personas'
import { eventTypeWords } from '~domain/outbox/words'

import { endCoolOffs, endDepositHolds } from './database'
import { dollars } from './money'
import { freshCode } from './personas'

/**
 * Steps that several journeys take, written as a person takes them:
 * through the screens, never through the database.
 */

/** How long a journey waits for background work to move something on. */
export const BACKGROUND = { timeout: 30_000 }

/**
 * The status pill at the top of a record's page: where a transfer, an
 * order or a hold stands.
 */
export function statusOf(page: Page) {
  return page.getByRole('main').locator('span[data-status]').first()
}

/**
 * Answers the dialog that asks for a code. Where the code is for one
 * payment, the dialog is named after it: "Withdraw $57.66".
 */
export async function enterFreshCode(
  page: Page,
  who: PersonaKey,
  title = 'Verify it is you',
  /** Called while the dialog asks, before the code is typed. */
  whileAsked?: (dialog: Locator) => Promise<void>
) {
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  await expect(dialog).toBeVisible()
  await whileAsked?.(dialog)
  await dialog
    .getByRole('textbox', { name: 'Authenticator code' })
    .fill(await freshCode(who))
}

/**
 * Asks for a deposit from the first linked account and ends on the
 * transfer's own page. Returns the transfer's id.
 */
export async function requestDeposit(page: Page, amount: string) {
  await page.goto('/app/deposit')
  await page.getByRole('textbox', { name: 'Amount' }).fill(amount)
  await page.getByRole('combobox', { name: 'From' }).click()
  await page.getByRole('option', { name: /^Everyday checking/ }).click()
  await page
    .getByRole('button', { name: `Deposit ${dollars(amount)}`, exact: true })
    .click()
  await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
  return page.url().split('/').pop() as string
}

/**
 * A deposit that has arrived: asked for, and waited for on its page. It can
 * leave as well, since the days in which it could not are over.
 */
export async function depositAndWait(page: Page, amount: string) {
  const id = await requestDeposit(page, amount)
  await expect(statusOf(page)).toHaveText('Completed', BACKGROUND)
  await endDepositHolds()
  return id
}

/**
 * A write the server refused for want of a fresh code: 403 with
 * STEP_UP_REQUIRED, and not for any other reason.
 */
export async function expectStepUpRequired(response: APIResponse) {
  expect(response.status()).toBe(403)
  const problem = (await response.json()) as { code: string }
  expect(problem.code).toBe('STEP_UP_REQUIRED')
}

/** The id of the newest transfer on the customer's first page. */
async function newestTransfer(page: Page) {
  const response = await page.request.get('/api/v1/transfers')
  expect(response.status()).toBe(200)
  const { transfers } = (await response.json()) as {
    transfers: { id: string }[]
  }
  return transfers[0]?.id
}

/**
 * The window that asks for a code for one payment or one address. It is
 * named after what the code approves, and says who gets it.
 */
async function codeFor(page: Page, title: string, to: string) {
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  // An address is shown with the capitals of its checksum
  await expect(dialog.getByRole('definition').last()).toContainText(to, {
    ignoreCase: true,
  })
  await expect(dialog.getByText('approve this and nothing else')).toBeVisible()
  return dialog
}

/**
 * Asks for a bank withdrawal to the first linked account, which needs
 * a fresh code from the authenticator app. Ends on the transfer's own
 * page and returns its id.
 *
 * First it shows that the code is the server's rule and not only the
 * screen's: the same request sent straight to the API, with no code
 * given, is refused and makes no transfer. The persona must hold no
 * unspent grant for a withdrawal, which a fresh sign-in does not.
 */
export async function requestWithdrawal(
  page: Page,
  who: PersonaKey,
  amount: string,
  /** Called while the dialog asks for the code, before it is typed. */
  whileAsked?: (dialog: Locator) => Promise<void>
) {
  const sources = await page.request.get('/api/v1/funding-sources')
  const { fundingSources } = (await sources.json()) as {
    fundingSources: { id: string; label: string }[]
  }
  const account = fundingSources.find(
    (source) => source.label === 'Everyday checking'
  )
  expect(account, 'the linked account the screen offers').toBeDefined()
  const newest = await newestTransfer(page)
  await expectStepUpRequired(
    await page.request.post('/api/v1/withdrawals', {
      headers: { 'Idempotency-Key': randomUUID() },
      data: { amount, fundingSourceId: account!.id },
    })
  )
  expect(await newestTransfer(page)).toBe(newest)

  await page.goto('/app/withdraw')
  await page.getByRole('textbox', { name: 'Amount' }).fill(amount)
  await page.getByRole('combobox', { name: 'To' }).click()
  await page.getByRole('option', { name: /^Everyday checking/ }).click()
  const action = `Withdraw ${dollars(amount)}`
  await page.getByRole('button', { name: action, exact: true }).click()

  // The code is for this amount to this account, and the dialog says so
  await enterFreshCode(page, who, action, async (dialog) => {
    await expect(dialog.getByText(/^Everyday checking, /)).toBeVisible()
    await whileAsked?.(dialog)
  })
  await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
  return page.url().split('/').pop() as string
}

/**
 * Buys shares at the market price, and ends on the order's page.
 * Returns the order's id.
 */
export async function buyAtMarket(page: Page, symbol: string, shares: string) {
  await page.goto(`/app/trade/${symbol}`)
  await page.getByRole('textbox', { name: 'Shares' }).fill(shares)
  await page
    .getByRole('button', { name: `Buy ${shares} ${symbol}`, exact: true })
    .click()
  await expect(page).toHaveURL(/\/app\/orders\/[\w-]+$/)
  return page.url().split('/').pop() as string
}

/**
 * Converts dollars to ACUSD, and ends with the conversion on the page.
 * Returns the conversion's id.
 */
export async function convertToAcusd(page: Page, amount: string) {
  await page.goto('/app/convert')
  await page.getByRole('textbox', { name: 'Amount' }).fill(amount)
  // The form says what it gives before anything is sent
  await expect(page.getByText(`${amount} ACUSD`)).toBeVisible()
  await page
    .getByRole('button', { name: `Convert ${dollars(amount)}`, exact: true })
    .click()
  await expect(page).toHaveURL(/[?&]conversion=[\w-]+/)
  return new URL(page.url()).searchParams.get('conversion') as string
}

export async function choose(page: Page, question: string, answer: string) {
  await page.getByRole('combobox', { name: question }).click()
  await page.getByRole('option', { name: answer, exact: true }).click()
}

/**
 * Releases a hold, or asks a second person to: the button, a reason in the
 * dialog that says what it is about, then a code for that and no other.
 */
export async function releaseHold(
  page: Page,
  who: PersonaKey,
  options: {
    label: 'Release' | 'Ask to release'
    /** As the page writes it: "$57.66". */
    amount: string
    reason: string
    /** Called with the dialog that asks for the reason. */
    whileAsked?: (dialog: Locator) => Promise<void>
  }
) {
  const { label, amount, reason } = options
  await page.getByRole('button', { name: label, exact: true }).click()
  const confirm = page.getByRole('dialog', { name: `${label} ${amount}?` })
  await options.whileAsked?.(confirm)
  await choose(page, 'Why it is released', reason)
  await confirm.getByRole('button', { name: label, exact: true }).click()
  await enterFreshCode(page, who, `${label} ${amount}`, async (dialog) => {
    await expect(dialog.getByText(reason, { exact: true })).toBeVisible()
  })
}

/**
 * Turns the pause of one type of event on or off from the outbox
 * screen, as it is on screen now: the button, a reason, and a fresh
 * code when the screen asks for one. Ends once the button has turned
 * into the other one, which happens only after the server answered.
 */
async function setPause(
  page: Page,
  who: PersonaKey,
  /** In words, as the buttons say it (src/domain/outbox/words.ts). */
  type: string,
  turn: { label: 'Pause' | 'Run again'; title: string; reason: string }
) {
  await page
    .getByRole('button', { name: `${turn.label} ${type}`, exact: true })
    .click()
  const confirm = page.getByRole('dialog', { name: turn.title })
  await choose(page, 'Why', turn.reason)
  await confirm.getByRole('button', { name: turn.label, exact: true }).click()
  // The code is asked for unless this page verified a moment ago
  const verify = page.getByRole('dialog', { name: 'Verify it is you' })
  const other = page.getByRole('button', {
    name: `${turn.label === 'Pause' ? 'Run again' : 'Pause'} ${type}`,
    exact: true,
  })
  await expect(verify.or(other).first()).toBeVisible()
  if (await verify.isVisible()) {
    await verify
      .getByRole('textbox', { name: 'Authenticator code' })
      .fill(await freshCode(who))
  }
  await expect(other).toBeVisible()
}

/**
 * Pauses the handler of one type of event from the outbox screen, as
 * an ops admin does. Its events stay pending, in order, until it runs
 * again. Returns the step that lets it run again, on the same page.
 */
export async function pauseEventType(
  page: Page,
  who: PersonaKey,
  type: string
) {
  await page.goto('/ops/outbox')
  const words = eventTypeWords(type)
  await setPause(page, who, words, {
    label: 'Pause',
    title: `Pause "${words}"?`,
    reason: 'Planned work on the system',
  })
  return () =>
    setPause(page, who, words, {
      label: 'Run again',
      title: `Let "${words}" run again?`,
      reason: 'The planned work is done',
    })
}

/**
 * Onboarding as far as a person: the answers sent, and the identity
 * check finished with "Send to a reviewer". Ends once the customer's
 * page says a reviewer has the application.
 */
export async function sendOnboardingToReviewer(page: Page) {
  await page.goto('/app/onboarding')
  await page.getByRole('button', { name: 'For myself' }).click()
  await expect(page.getByText('Not started').first()).toBeVisible()
  await choose(page, 'Country you live in', 'Portugal')
  await choose(page, 'Employment status', 'Employed')
  await choose(page, 'Where your money comes from', 'Salary')
  await page
    .getByRole('radiogroup', { name: /senior public office/ })
    .getByRole('radio', { name: 'No' })
    .check()
  await page.getByRole('button', { name: 'Send for checking' }).click()
  // The identity check opens in background work the send kicked off
  const finish = page.getByRole('link', { name: 'Finish the identity check' })
  await expect(finish).toBeVisible(BACKGROUND)

  await finish.click()
  await expect(
    page.getByText('Sandbox: this is not a real check')
  ).toBeVisible()
  await page.getByRole('radio', { name: /^Send to a reviewer/ }).check()
  await page.getByRole('button', { name: 'Finish the check' }).click()
  await expect(page).toHaveURL(/\/app\/onboarding$/)
  await expect(
    page.getByRole('heading', {
      name: 'A reviewer is looking at your application',
    })
  ).toBeVisible(BACKGROUND)
}

/**
 * Every status the record pages of this window display, in order, from
 * now on and across page loads. A status shown for a moment and then
 * replaced would pass a look at the end, so the page reports each one.
 */
export async function recordStatuses(page: Page): Promise<string[]> {
  const shown: string[] = []
  await page.exposeFunction('reportStatus', (text: string) => {
    shown.push(text)
  })
  await page.addInitScript(() => {
    const report = (window as unknown as Record<string, (text: string) => void>)
      .reportStatus
    let last = ''
    new MutationObserver(() => {
      const pill = document.querySelector('main span[data-status]')
      const text = pill?.textContent ?? ''
      if (text && text !== last) report(text)
      last = text
    }).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
    })
  })
  return shown
}

/** A transfer as the customer's API answers it. */
export async function transferOf(page: Page, id: string) {
  const response = await page.request.get(`/api/v1/transfers/${id}`)
  expect(response.status()).toBe(200)
  const { transfer } = (await response.json()) as {
    transfer: { state: string; final: boolean }
  }
  return transfer
}

/** What a person answers about a new address, as the form's lists say it. */
export interface AddressAnswers {
  label: string
  address: string
  /** The provider that holds it, or null for a wallet of one's own keys. */
  provider: string | null
  /** The name of another person who receives there. */
  recipient?: string
}

/**
 * Adds an address to the list on the withdraw page, behind a code, and
 * then lets its cool-off of a day pass: the one thing a journey cannot
 * wait for, so the database is told that it did.
 */
export async function addAddress(
  page: Page,
  who: PersonaKey,
  answers: AddressAnswers
) {
  await page.goto('/app/withdraw')
  await page.getByRole('textbox', { name: 'Name' }).fill(answers.label)
  await page.getByRole('textbox', { name: 'Address' }).fill(answers.address)
  await choose(
    page,
    'What kind of wallet is it?',
    answers.provider === null
      ? 'A private wallet (own keys)'
      : 'At an exchange or provider'
  )
  if (answers.provider !== null) {
    await choose(page, 'Provider', answers.provider)
  }
  await choose(
    page,
    'Who receives the money?',
    answers.recipient ? 'Another person' : 'You'
  )
  if (answers.recipient) {
    await page
      .getByRole('textbox', { name: 'Their full name' })
      .fill(answers.recipient)
  }
  await page.getByRole('button', { name: 'Add address' }).click()
  // Each address takes a code of its own
  const dialog = await codeFor(page, 'Add an address', answers.address)
  await dialog
    .getByRole('textbox', { name: 'Authenticator code' })
    .fill(await freshCode(who))
  await expect(
    page.getByRole('listitem').filter({ hasText: answers.address })
  ).toBeVisible()
  await endCoolOffs()
}

/**
 * Sends ACUSD to an address on the list, behind a code of its own. Ends
 * on the transfer's page and returns its id.
 */
export async function sendToAddress(
  page: Page,
  who: PersonaKey,
  label: string,
  amount: string
) {
  await page.goto('/app/withdraw')
  await page.getByRole('radio', { name: /^To an address/ }).check()
  await page.getByRole('textbox', { name: 'Amount' }).fill(amount)
  await page.getByRole('combobox', { name: 'To', exact: true }).click()
  await page.getByRole('option', { name: new RegExp(`^${label}, `) }).click()
  const action = `Send ${amount} ACUSD`
  await page.getByRole('button', { name: action, exact: true }).click()
  await enterFreshCode(page, who, action)
  await expect(page).toHaveURL(/\/app\/transfers\/[\w-]+$/)
  return page.url().split('/').pop() as string
}
