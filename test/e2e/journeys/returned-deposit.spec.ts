import {
  BACKGROUND,
  requestDeposit,
  statusOf,
  transferOf,
} from '../support/flows'
import { balanceOf, balancesOnScreen, units } from '../support/money'
import { expect, test } from '../support/test'

test('a deposit the bank sends back never shows as done, and never reaches the balance', async ({
  signedIn,
}) => {
  const page = await signedIn('jordan')
  const before = balanceOf(await balancesOnScreen(page), 'USD')

  // Everything the screens are told, and every status they show, from
  // here on. A success shown for a moment and then replaced would pass
  // a look at the end, so the pages report each status they display.
  const statesSent: string[] = []
  const availableSent: bigint[] = []
  const statusesShown: string[] = []
  page.on('response', async (response) => {
    const path = new URL(response.url()).pathname
    try {
      if (/^\/api\/v1\/transfers\/[\w-]+$/.test(path)) {
        const { transfer } = await response.json()
        statesSent.push(transfer.state)
      }
      if (path === '/api/v1/balances') {
        const { balances } = await response.json()
        for (const balance of balances) {
          if (balance.asset.code === 'USD') {
            availableSent.push(units(balance.available))
          }
        }
      }
    } catch {
      // A body the page navigated away from before it was read
    }
  })
  await page.exposeFunction('reportStatus', (text: string) => {
    statusesShown.push(text)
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

  // An amount that ends in 13 cents: the mock bank returns it at the
  // moment it would have settled (docs/providers/rails.md)
  const id = await test.step('Jordan asks for a deposit of $120.13', () =>
    requestDeposit(page, '120.13'))

  await test.step('it says it is processing, and adds nothing that can be spent', async () => {
    await expect(statusOf(page)).toHaveText('Processing')
    const usd = balanceOf(await balancesOnScreen(page), 'USD')
    expect((await transferOf(page, id)).state).toBe('processing')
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
      page.getByRole('link', { name: /Deposit .* \$120\.13 Returned/ })
    ).toBeVisible()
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
