import { BACKGROUND, depositAndWait, statusOf } from '../support/flows'
import { balanceOf, balancesOnScreen, units } from '../support/money'
import { expect, test } from '../support/test'

test('converting dollars to ACUSD: in progress, then done, and both balances are right', async ({
  signedIn,
}) => {
  const page = await signedIn('jordan')
  await test.step('Jordan has dollars to convert', () =>
    depositAndWait(page, '200.00'))
  const before = await balancesOnScreen(page)
  const amount = units('50.00')

  await test.step('Jordan converts $50.00 to ACUSD', async () => {
    await page.goto('/app/convert')
    await page.getByRole('textbox', { name: 'Amount' }).fill('50.00')
    await expect(page.getByText('50.00 ACUSD')).toBeVisible()
    await page.getByRole('button', { name: 'Convert to ACUSD' }).click()
    await expect(page).toHaveURL(/[?&]conversion=[\w-]+/)
  })

  await test.step('it is in progress, and the dollars are set aside at once', async () => {
    await expect(
      page.getByRole('heading', { name: 'Dollars to ACUSD' })
    ).toBeVisible()
    // The mock issuer answers seconds later, so the first look always
    // finds it under way
    await expect(statusOf(page)).toHaveText('In progress')
    const available = page.getByText(/^Available: [\d,.]+ USD/)
    await expect(async () => {
      expect(units(await available.innerText())).toBe(
        balanceOf(before, 'USD').available - amount
      )
    }).toPass()
  })

  await test.step('the chain confirms it, and the page says so by itself', async () => {
    await expect(statusOf(page)).toHaveText('Done', BACKGROUND)
    await expect(page.getByText('You got', { exact: true })).toBeVisible()
    await expect(page.getByText('50.00 ACUSD')).toBeVisible()
  })

  await test.step('the dollars went down and the ACUSD went up by the same amount', async () => {
    const after = await balancesOnScreen(page)
    const [usdBefore, usdAfter] = [before, after].map((b) =>
      balanceOf(b, 'USD')
    )
    const [acusdBefore, acusdAfter] = [before, after].map((b) =>
      balanceOf(b, 'ACUSD')
    )
    expect(usdAfter.available).toBe(usdBefore.available - amount)
    expect(usdAfter.locked).toBe(usdBefore.locked)
    expect(acusdAfter.available).toBe(acusdBefore.available + amount)
    expect(acusdAfter.pending).toBe(acusdBefore.pending)
  })
})
