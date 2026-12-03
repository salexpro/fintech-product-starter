import { BACKGROUND, depositAndWait, statusOf } from '../support/flows'
import { balanceOf, balancesOnScreen, units } from '../support/money'
import { expect, test } from '../support/test'

test('buying shares: the order fills, and the shares and the dollars move by exactly its fills', async ({
  signedIn,
}) => {
  const page = await signedIn('jordan')
  await test.step('Jordan has dollars to spend', () =>
    depositAndWait(page, '1000.00'))
  const before = await balancesOnScreen(page)

  await test.step('Jordan buys 2 shares of ACME at the market price', async () => {
    await page.goto('/app/trade/ACME')
    await page.getByRole('textbox', { name: 'Shares' }).fill('2')
    await page.getByRole('button', { name: 'Buy ACME' }).click()
    await expect(page).toHaveURL(/\/app\/orders\/[\w-]+$/)
    await expect(statusOf(page)).toHaveText('Open')
    await expect(page.getByText('Open. Nothing has filled yet.')).toBeVisible()
  })

  await test.step('the broker fills it, and the page says so by itself', async () => {
    await expect(statusOf(page)).toHaveText('Filled', BACKGROUND)
    await expect(page.getByText('Filled in full.')).toBeVisible()
  })

  const fills = await test.step('the fills are listed', async () => {
    const table = page.getByRole('table', { name: 'Fills of this order' })
    await expect(table).toBeVisible()
    const rows = await table
      .locator('tbody tr')
      .evaluateAll((elements) =>
        elements.map((row) =>
          [...row.querySelectorAll('td')].map(
            (cell) => (cell as HTMLElement).innerText
          )
        )
      )
    expect(rows.length).toBeGreaterThan(0)
    // When, Shares, Price, Amount
    return rows.map(([, shares, , amount]) => ({
      shares: units(shares),
      amount: units(amount),
    }))
  })
  const shares = fills.reduce((sum, fill) => sum + fill.shares, 0n)
  const cost = fills.reduce((sum, fill) => sum + fill.amount, 0n)
  expect(shares).toBe(units('2'))

  await test.step('the order costs what its fills add up to', async () => {
    const costRow = page.getByRole('term').filter({ hasText: /^Cost$/ })
    const shown = costRow.locator('xpath=following-sibling::*[1]')
    expect(units(await shown.innerText())).toBe(cost)
  })

  await test.step('the shares and the dollars moved by exactly the fills', async () => {
    const after = await balancesOnScreen(page)
    const [usdBefore, usdAfter] = [before, after].map((b) =>
      balanceOf(b, 'USD')
    )
    const [acmeBefore, acmeAfter] = [before, after].map((b) =>
      balanceOf(b, 'ACME')
    )
    expect(acmeAfter.available).toBe(acmeBefore.available + shares)
    expect(usdAfter.available).toBe(usdBefore.available - cost)
    // What the order set aside has all come back or been spent
    expect(usdAfter.locked).toBe(usdBefore.locked)
    expect(acmeAfter.locked).toBe(acmeBefore.locked)
  })
})
