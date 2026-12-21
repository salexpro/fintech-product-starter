import type { Page } from '@playwright/test'

import { atEachWidth } from '../support/axe'
import {
  addAddress,
  BACKGROUND,
  choose,
  convertToAcusd,
  depositAndWait,
  sendToAddress,
  statusOf,
} from '../support/flows'
import { balanceOf, balancesOnScreen, units } from '../support/money'
import { freshCode } from '../support/personas'
import { expect, test } from '../support/test'

/**
 * The Travel Rule, as the people in it meet it: the customer who says
 * who receives, the provider on the other side (the mock's), and the
 * reviewer who decides what no rule can.
 */

/** ACUSD for Jordan to send, in millionths. */
async function acusd(page: Page) {
  await depositAndWait(page, '100.00')
  await convertToAcusd(page, '60.00')
  await expect(statusOf(page)).toHaveText('Done', BACKGROUND)
  return balanceOf(await balancesOnScreen(page), 'ACUSD').available
}

/** What a customer must never read while a person looks at their send. */
const REVEALING = /review|a person|staff|rule/i

test('a send goes out once the provider on the other side has accepted who receives', async ({
  signedIn,
}) => {
  const jordan = await signedIn('jordan')
  const before = await test.step('Jordan has ACUSD', () => acusd(jordan))
  await test.step('Jordan adds a friend at an exchange, and says who they are', async () => {
    await jordan.goto('/app/withdraw')
    await expect(
      jordan.getByRole('heading', { level: 1, name: 'Withdraw' })
    ).toBeVisible()
    // With every question it can ask, and what it says to no answer
    await choose(
      jordan,
      'What kind of wallet is it?',
      'At an exchange or provider'
    )
    await choose(jordan, 'Who receives the money?', 'Another person')
    await jordan.getByRole('button', { name: 'Add address' }).click()
    await expect(jordan.getByText('Choose the provider.')).toBeVisible()
    await atEachWidth(jordan, 'the address form')
    await addAddress(jordan, 'jordan', {
      label: 'Nadia',
      address: `0x${'a1'.repeat(20)}`,
      provider: 'Harbor Demo Exchange',
      recipient: 'Nadia Ferro',
    })
    await expect(
      jordan.getByText('The account of Nadia Ferro at Harbor Demo Exchange')
    ).toBeVisible()
  })

  const id = await sendToAddress(jordan, 'jordan', 'Nadia', '12.00')
  await expect(
    jordan.getByText("Checking the recipient's details")
  ).toBeVisible(BACKGROUND)
  await expect(jordan.getByText('Sent to the network')).toBeHidden()
  await expect(statusOf(jordan)).toHaveText('Completed', BACKGROUND)
  expect(balanceOf(await balancesOnScreen(jordan), 'ACUSD').available).toBe(
    before - units('12.00')
  )

  await test.step('Riley reads what was sent, and an auditor no names', async () => {
    const riley = await signedIn('riley')
    await riley.goto(`/ops/transfers/${id}`)
    await riley
      .getByRole('link', { name: 'Open the Travel Rule record' })
      .click()
    await expect(statusOf(riley)).toHaveText('Satisfied')
    await expect(riley.getByText('Jordan Lee', { exact: true })).toBeVisible()
    await expect(riley.getByText('Nadia Ferro', { exact: true })).toBeVisible()
    await atEachWidth(riley, 'a satisfied record')

    const avery = await signedIn('avery')
    await avery.goto(`/ops/travel-rule/${id}`)
    await expect(statusOf(avery)).toHaveText('Satisfied')
    await expect(avery.getByRole('main')).not.toContainText('Nadia')
    await expect(avery.getByRole('main')).not.toContainText('Jordan Lee')
  })
})

test('a provider that does not know the recipient declines, and the money comes back', async ({
  signedIn,
}) => {
  const jordan = await signedIn('jordan')
  const before = await acusd(jordan)
  await addAddress(jordan, 'jordan', {
    label: 'Oskar',
    address: `0x${'b2'.repeat(20)}`,
    provider: 'Quarry Demo Custody',
    recipient: 'Oskar Blom',
  })
  await sendToAddress(jordan, 'jordan', 'Oskar', '15.00')
  await expect(statusOf(jordan)).toHaveText('Failed', BACKGROUND)
  await expect(
    jordan.getByText('The recipient could not be confirmed')
  ).toBeVisible()
  expect(balanceOf(await balancesOnScreen(jordan), 'ACUSD')).toMatchObject({
    available: before,
    locked: 0n,
  })
})

test('a send to a provider nobody can reach waits for a reviewer, and Jordan reads only that it is processing', async ({
  signedIn,
}) => {
  const jordan = await signedIn('jordan')
  await acusd(jordan)
  await addAddress(jordan, 'jordan', {
    label: 'Elsewhere',
    address: `0x${'c3'.repeat(20)}`,
    provider: 'Another provider',
  })
  const id = await sendToAddress(jordan, 'jordan', 'Elsewhere', '18.00')

  const riley = await signedIn('riley')
  await test.step('Riley finds it in the queue', async () => {
    await expect(async () => {
      await riley.goto('/ops/travel-rule')
      await riley
        .getByRole('link', { name: '18.00 ACUSD' })
        .click({ timeout: 2_000 })
    }).toPass(BACKGROUND)
    await expect(riley).toHaveURL(new RegExp(`/ops/travel-rule/${id}$`))
    await expect(statusOf(riley)).toHaveText('In review')
    await expect(
      riley.getByText(/The provider is not on the list\./).first()
    ).toBeVisible()
    await atEachWidth(riley, 'a record in review')
    await riley.goto('/ops/travel-rule')
    await expect(riley.getByRole('link', { name: '18.00 ACUSD' })).toBeVisible()
    await atEachWidth(riley, 'the Travel Rule queue')
    await riley.goto(`/ops/travel-rule/${id}`)
  })

  await test.step('Jordan is not told that a person looks', async () => {
    await jordan.reload()
    await expect(statusOf(jordan)).toHaveText('Processing')
    await expect(jordan.getByRole('main')).not.toContainText(REVEALING)
  })

  await test.step('Riley says how the details were sent, behind a code', async () => {
    await riley.getByRole('button', { name: 'Approve' }).click()
    const confirm = riley.getByRole('dialog', { name: 'Approve this record?' })
    await expect(confirm).toBeVisible()
    await atEachWidth(riley, 'the approve dialog')
    await choose(
      riley,
      'How it was met',
      'The provider got the details another way'
    )
    await confirm.getByRole('button', { name: 'Approve' }).click()
    await riley
      .getByRole('dialog', { name: 'Verify it is you' })
      .getByRole('textbox', { name: 'Authenticator code' })
      .fill(await freshCode('riley'))
    await expect(statusOf(riley)).toHaveText('Satisfied')
  })
  await expect(statusOf(jordan)).toHaveText('Completed', BACKGROUND)
  await expect(jordan.getByRole('main')).not.toContainText(REVEALING)
})
