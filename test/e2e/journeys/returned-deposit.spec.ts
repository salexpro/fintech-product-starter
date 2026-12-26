import {
  BACKGROUND,
  recordStatuses,
  requestDeposit,
  statusOf,
} from '../support/flows'
import { balanceOf, balancesOnScreen, units } from '../support/money'
import { expect, test } from '../support/test'

test('a deposit the bank sends back never shows as done, and never reaches the balance', async ({
  signedIn,
}) => {
  const page = await signedIn('jordan')
  const before = balanceOf(await balancesOnScreen(page), 'USD')

  // Everything the screens are sent and every status they show, from
  // here on
  const statesSent: string[] = []
  const availableSent: bigint[] = []
  page.context().on('response', async (response) => {
    const path = new URL(response.url()).pathname
    try {
      if (/^\/api\/v1\/transfers\/[\w-]+$/.test(path)) {
        const { transfer } = await response.json()
        statesSent.push(transfer.state)
      }
      if (path === '/api/v1/balances' || path === '/api/v1/portfolio') {
        const { balances, positions } = await response.json()
        for (const { asset, available } of balances ?? positions) {
          if (asset.code === 'USD') availableSent.push(units(available))
        }
      }
    } catch {
      // A body the page navigated away from before it was read
    }
  })
  const statusesShown = await recordStatuses(page)

  // An amount that ends in 13 cents: the mock bank returns it at the
  // moment it would have settled (docs/providers/rails.md)
  const id = await test.step('Jordan asks for a deposit of $120.13', () =>
    requestDeposit(page, '120.13'))

  // The home page stays open beside it, and asks again while money moves
  const home = await page.context().newPage()
  await home.goto('/app')

  await test.step('it says it is processing, and adds nothing that can be spent', async () => {
    await expect(statusOf(page)).toHaveText('Processing')
    // In every state it passes through, returned included
    const usd = balanceOf(await balancesOnScreen(page), 'USD')
    expect(usd.available).toBe(before.available)
  })

  await test.step('the bank sends it back, and the page says so', async () => {
    await page.goto(`/app/transfers/${id}`)
    await expect(statusOf(page)).toHaveText('Returned', BACKGROUND)
    await expect(
      page.getByText('Your bank sent this deposit back')
    ).toBeVisible()
    await expect(
      page.getByText('Nothing was added to your balance.', { exact: false })
    ).toBeVisible()
  })

  await test.step('the list shows it as returned too', async () => {
    await page.goto('/app/transfers')
    await expect(
      page.getByRole('link', { name: /^Deposit .* Returned \+\$120\.13$/ })
    ).toBeVisible()
  })

  await test.step('the home page learns of it by itself', async () => {
    const latest = home.getByRole('link', { name: /^Deposit .* \+\$120\.13$/ })
    await expect(latest).toContainText('Returned', BACKGROUND)
    await home.close()
  })

  await test.step('the balance is as it was before', async () => {
    const usd = balanceOf(await balancesOnScreen(page), 'USD')
    expect(usd.available).toBe(before.available)
    expect(usd.pending).toBe(before.pending)
  })

  await test.step('at no point was it shown or sent as done', async () => {
    expect(statesSent).toContain('returned')
    expect(statesSent).not.toContain('completed')
    expect(statusesShown).toContain('Returned')
    expect(statusesShown).not.toContain('Completed')
    expect(availableSent.length).toBeGreaterThan(0)
    for (const available of availableSent) {
      expect(available).toBe(before.available)
    }
  })
})
