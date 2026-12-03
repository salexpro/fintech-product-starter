import {
  BACKGROUND,
  requestDeposit,
  statusOf,
  transferOf,
} from '../support/flows'
import { balanceOf, balancesOnScreen, units } from '../support/money'
import { expect, test } from '../support/test'

test('a deposit is pending until the bank settles it, and only then can it be spent', async ({
  signedIn,
}) => {
  const page = await signedIn('jordan')
  const amount = units('120.00')
  const before = balanceOf(await balancesOnScreen(page), 'USD')

  const id = await test.step('Jordan asks for a deposit of $120.00', () =>
    requestDeposit(page, '120.00'))

  await test.step('the deposit says it is processing', async () => {
    await expect(statusOf(page)).toHaveText('Processing')
    await expect(page.getByText('$120.00', { exact: true })).toBeVisible()
    await expect(
      page.getByText('Your bank is moving the money.', { exact: false })
    ).toBeVisible()
  })

  await test.step('once the bank has it, the money shows as pending and cannot be spent yet', async () => {
    // The ledger moves when the bank takes the instruction, a moment
    // after the request, in background work the request kicked off
    let usd = before
    await expect
      .poll(async () => {
        usd = balanceOf(await balancesOnScreen(page), 'USD')
        return usd.pending
      }, BACKGROUND)
      .toBe(before.pending + amount)
    // The first status check comes five seconds after the hand-over,
    // so the deposit cannot have settled while the balance was read
    expect((await transferOf(page, id)).state).toBe('processing')
    expect(usd.available).toBe(before.available)
  })

  await test.step('the bank settles it, and the page says so by itself', async () => {
    await page.goto(`/app/transfers/${id}`)
    await expect(statusOf(page)).toHaveText('Completed', BACKGROUND)
    await expect(
      page.getByText('The money arrived and is in your available balance.')
    ).toBeVisible()
  })

  await test.step('only now is the money available', async () => {
    const usd = balanceOf(await balancesOnScreen(page), 'USD')
    expect(usd.available).toBe(before.available + amount)
    expect(usd.pending).toBe(before.pending)
  })
})
