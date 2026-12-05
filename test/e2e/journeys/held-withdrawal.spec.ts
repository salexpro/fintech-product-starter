import { randomUUID } from 'node:crypto'

import {
  BACKGROUND,
  depositAndWait,
  expectStepUpRequired,
  requestWithdrawal,
  statusOf,
} from '../support/flows'
import { balanceOf, balancesOnScreen, units } from '../support/money'
import { freshCode } from '../support/personas'
import { expect, test } from '../support/test'

test('a withdrawal held by screening waits for a reviewer, who releases it behind a code', async ({
  signedIn,
  tick,
}) => {
  const jordan = await signedIn('jordan')
  await test.step('Jordan has dollars', () => depositAndWait(jordan, '500.00'))
  const before = balanceOf(await balancesOnScreen(jordan), 'USD')
  const amount = units('57.66')

  // Cents that end in 66: the mock screening provider asks a person to
  // look (docs/providers/screening.md)
  const transferId =
    await test.step('Jordan withdraws $57.66 to the bank, with a fresh code', () =>
      requestWithdrawal(jordan, 'jordan', '57.66'))

  await test.step('Jordan is told only that it is in review', async () => {
    await expect(statusOf(jordan)).toHaveText('In review', BACKGROUND)
    await expect(
      jordan.getByText('We are looking at this transfer.', { exact: false })
    ).toBeVisible()
    // Nothing of why: the reason and the provider stay with staff
    await expect(jordan.getByRole('main')).not.toContainText(
      /screening|provider|watch|SCREENING_/i
    )
    const usd = balanceOf(await balancesOnScreen(jordan), 'USD')
    expect(usd.available).toBe(before.available - amount)
    expect(usd.locked).toBe(before.locked + amount)
  })

  const riley = await signedIn('riley')
  await test.step('Riley finds the hold in the queue', async () => {
    await riley.goto('/ops/holds')
    await riley.getByRole('link', { name: '$57.66', exact: true }).click()
    await expect(
      riley.getByRole('heading', { level: 1, name: 'Withdrawal of $57.66' })
    ).toBeVisible()
    await expect(statusOf(riley)).toHaveText('Open')
    // The hold of this very withdrawal, and why it was held
    await expect(
      riley.getByRole('definition').filter({ hasText: transferId })
    ).toBeVisible()
    await expect(riley.getByText('SCREENING_PROVIDER_REVIEW')).toBeVisible()
  })

  await test.step('without a fresh code, the API refuses the release', async () => {
    const holdId = riley.url().split('/').pop()
    const read = await riley.request.get(`/api/ops/v1/holds/${holdId}`)
    const { version } = (await read.json()) as { version: number }
    await expectStepUpRequired(
      await riley.request.post(`/api/ops/v1/holds/${holdId}/release`, {
        headers: { 'Idempotency-Key': randomUUID() },
        data: { expectedVersion: version },
      })
    )
    await riley.reload()
    await expect(statusOf(riley)).toHaveText('Open')
  })

  await test.step('Riley releases it, behind a fresh code', async () => {
    await riley.getByRole('button', { name: 'Release' }).click()
    const dialog = riley.getByRole('dialog', { name: 'Verify it is you' })
    await expect(dialog.getByText('to release a hold')).toBeVisible()
    await dialog
      .getByRole('textbox', { name: 'Authenticator code' })
      .fill(await freshCode('riley'))
    await expect(statusOf(riley)).toHaveText('Released')
    await expect(
      riley
        .getByRole('region', { name: 'Decision' })
        .getByText('Released. The transfer goes on to its next step.')
    ).toBeVisible()
  })

  const morgan = await signedIn('morgan')
  await test.step('with nobody watching, the scheduled tick pays it out', async () => {
    await morgan.goto(`/ops/transfers/${transferId}`)
    await expect(async () => {
      await tick()
      await morgan.reload()
      await expect(statusOf(morgan)).toHaveText('Settled', { timeout: 1_000 })
    }).toPass({ ...BACKGROUND, intervals: [1_000, 2_000] })
  })

  await test.step('Morgan sees what it posted to the ledger', async () => {
    for (const journal of ['Withdrawal locked', 'Withdrawal settled']) {
      await expect(
        morgan.getByRole('heading', { level: 3, name: journal })
      ).toBeVisible()
      const lines = morgan.getByRole('table', {
        name: `The lines of ${journal.toLowerCase()}`,
      })
      await expect(lines.getByRole('row')).toHaveCount(3)
      await expect(lines.getByRole('cell', { name: '$57.66' })).toHaveCount(2)
    }
  })

  await test.step('Morgan sees its audit trail, and the hold its release', async () => {
    const trail = morgan.getByRole('region', { name: 'Audit trail' })
    await expect(trail.getByText('by Jordan Lee')).toBeVisible()
    await morgan.getByRole('link', { name: 'Open the hold' }).click()
    const holdTrail = morgan.getByRole('region', { name: 'Audit trail' })
    await expect(holdTrail.getByText('by Riley Chen')).toBeVisible()
  })

  await test.step('Jordan sees it completed, and the money gone', async () => {
    await jordan.goto(`/app/transfers/${transferId}`)
    await expect(statusOf(jordan)).toHaveText('Completed')
    const usd = balanceOf(await balancesOnScreen(jordan), 'USD')
    expect(usd.available).toBe(before.available - amount)
    expect(usd.locked).toBe(before.locked)
  })
})
