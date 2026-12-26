import AxeBuilder from '@axe-core/playwright'
import type { APIResponse, Page } from '@playwright/test'

import {
  BACKGROUND,
  depositAndWait,
  requestWithdrawal,
  statusOf,
} from '../support/flows'
import { expect, test } from '../support/test'

/**
 * Who may open what. Each refusal is checked on the screen and on the
 * API behind it, because a hidden button is not a permission.
 */

const NO_ACCESS = 'You do not have access to this area'
/** What staff read on a page of the console their role does not open. */
const NOT_FOR_ROLE = 'Your role does not open this page'

/** An API call refused for the role, and not for any other reason. */
async function expectForbidden(response: APIResponse) {
  expect(response.status()).toBe(403)
  expect(((await response.json()) as { code: string }).code).toBe('FORBIDDEN')
}

/** The refusal page passes the automated accessibility checks too. */
async function expectAccessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(
    violations.map((violation) => `${violation.id}: ${violation.help}`)
  ).toEqual([])
}

test('a customer is refused the ops console', async ({ signedIn }) => {
  const jordan = await signedIn('jordan')
  await jordan.goto('/ops/holds')
  await expect(jordan.getByText(NO_ACCESS)).toBeVisible()
  await expect(
    jordan.getByRole('link', { name: 'Go to your account' })
  ).toBeVisible()
  // Nothing of the console renders behind the notice
  await expect(jordan.getByRole('navigation', { name: 'Console' })).toHaveCount(
    0
  )
  await expectAccessible(jordan)

  await expectForbidden(await jordan.request.get('/api/ops/v1/holds'))
})

test('a reviewer cannot open the audit log', async ({ signedIn }) => {
  const riley = await signedIn('riley')
  await riley.goto('/ops')
  const console = riley.getByRole('navigation', { name: 'Console' })
  await expect(console.getByRole('link', { name: 'Holds' })).toBeVisible()
  await expect(console.getByRole('link', { name: 'Audit log' })).toHaveCount(0)

  await riley.goto('/ops/audit')
  await expect(riley.getByText(NOT_FOR_ROLE)).toBeVisible()
  // Staff stay in the console: the way on leads back to it
  await expect(
    riley.getByRole('link', { name: 'Back to the console' })
  ).toHaveAttribute('href', '/ops')
  await expect(riley.getByRole('heading', { name: 'Audit log' })).toHaveCount(0)
  await expectAccessible(riley)

  await expectForbidden(await riley.request.get('/api/ops/v1/audit'))
})

test('an auditor reads a hold and the audit log, and is offered no action', async ({
  signedIn,
}) => {
  const holdUrl =
    await test.step('a withdrawal of Jordan is held for review', async () => {
      const jordan = await signedIn('jordan')
      await depositAndWait(jordan, '100.00')
      // Cents that end in 66: screening holds it for a person
      await requestWithdrawal(jordan, 'jordan', '43.66')
      await expect(statusOf(jordan)).toHaveText('In review', BACKGROUND)

      const riley = await signedIn('riley')
      await riley.goto('/ops/holds')
      await riley.getByRole('link', { name: '$43.66', exact: true }).click()
      await expect(riley).toHaveURL(/\/ops\/holds\/[\w-]+$/)
      // What a reviewer is offered, and the auditor is not
      const decision = riley.getByRole('region', { name: 'Decision' })
      await expect(
        decision.getByRole('button', { name: 'Release' })
      ).toBeEnabled()
      await expect(
        decision.getByRole('button', { name: 'Reject' })
      ).toBeEnabled()
      return riley.url()
    })

  const avery = await signedIn('avery')

  await test.step('the auditor reads the hold, with no button to decide it', async () => {
    await avery.goto(holdUrl)
    await expect(statusOf(avery)).toHaveText('Open')
    const decision = avery.getByRole('region', { name: 'Decision' })
    await expect(
      decision.getByText('Your role can look at holds but cannot decide them.')
    ).toBeVisible()
    await expect(avery.getByRole('button', { name: 'Release' })).toHaveCount(0)
    await expect(avery.getByRole('button', { name: 'Reject' })).toHaveCount(0)
    const holdId = holdUrl.split('/').pop()
    await expectForbidden(
      await avery.request.post(`/api/ops/v1/holds/${holdId}/release`, {
        headers: { 'Idempotency-Key': crypto.randomUUID() },
        data: { expectedVersion: 1, note: 'KNOWN_COUNTERPARTY' },
      })
    )
  })

  await test.step('the auditor reads the audit log', async () => {
    await avery.goto('/ops/audit')
    await expect(
      avery.getByRole('heading', { level: 1, name: 'Audit log' })
    ).toBeVisible()
  })

  await test.step('the console home says how long the hold has waited, by a frozen clock', async () => {
    // The home writes ages in words, from the browser's clock. Frozen
    // two and a half hours after the oldest hold, it reads the same on
    // every run.
    const overview = await avery.request.get('/api/ops/v1/overview')
    const { holds } = (await overview.json()) as {
      holds: { open: number; oldestAt: string }
    }
    const frozen = new Date(Date.parse(holds.oldestAt) + 2.5 * 60 * 60 * 1000)
    await avery.clock.setFixedTime(frozen)
    await avery.goto('/ops')
    const holdsLine = avery
      .getByRole('region', { name: 'Needs attention' })
      .getByRole('link', { name: /^Holds/ })
    await expect(holdsLine).toContainText(`${holds.open} waiting`)
    await expect(holdsLine).toContainText('The oldest: 2 hours')
    await expect(holdsLine).toHaveAttribute('href', '/ops/holds')
  })
})
