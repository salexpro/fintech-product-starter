import {
  BACKGROUND,
  buyAtMarket,
  depositAndWait,
  statusOf,
} from '../support/flows'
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
    await buyAtMarket(page, 'ACME', '2')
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
    return rows.map(([, shares, price, amount]) => ({
      shares: units(shares),
      price: units(price),
      amount: units(amount),
    }))
  })
  const shares = fills.reduce((sum, fill) => sum + fill.shares, 0n)
  const cost = fills.reduce((sum, fill) => sum + fill.amount, 0n)
  expect(shares).toBe(units('2'))

  await test.step('each fill costs its shares times its price, in whole cents', async () => {
    // A buy rounds up to the cent, once for the fills so far, and each
    // fill moves what that adds (fillAmountFor in src/domain/orders).
    // The screen writes the whole price and shares, so the product is
    // exact: millionths times millionths.
    const toCentsUp = (exact: bigint) => {
      const perCent = 10n ** 10n
      return (exact + perCent - 1n) / perCent
    }
    let exact = 0n
    let recorded = 0n
    for (const fill of fills) {
      exact += fill.shares * fill.price
      const expected = toCentsUp(exact) - recorded
      expect(fill.amount / 10_000n).toBe(expected)
      recorded += expected
    }
  })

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
