import { expect, type Page } from '@playwright/test'

/**
 * Reading money off the screen. Every amount is turned into a bigint of
 * millionths, the finest scale the app has (ACUSD and shares), so
 * dollars, ACUSD and shares all compare exactly, with no float.
 */

const SCALE = 6

/**
 * An amount as the screen writes it, in millionths: "$1,234.56",
 * "50.00", "2 ACME" or "-$3.10".
 */
export function units(text: string): bigint {
  const match = /(-)?\$?([\d,]+)(?:\.(\d+))?/.exec(text.trim())
  if (!match) throw new Error(`Not an amount: "${text}"`)
  const [, minus, whole, fraction = ''] = match
  if (fraction.length > SCALE) throw new Error(`Too precise: "${text}"`)
  const value = BigInt(whole.replace(/,/g, '') + fraction.padEnd(SCALE, '0'))
  return minus ? -value : value
}

export interface Balance {
  available: bigint
  pending: bigint
  locked: bigint
}

const NONE: Balance = { available: 0n, pending: 0n, locked: 0n }

/**
 * The customer's balances as the overview shows them, by asset code.
 * An asset the overview does not list holds nothing.
 *
 * Read at a width where Pending and Locked have columns of their own.
 */
export async function balancesOnScreen(
  page: Page
): Promise<Record<string, Balance>> {
  await page.goto('/app')
  const table = page.getByRole('table', { name: 'Your balances by asset' })
  const empty = page.getByText('No balances yet')
  await expect(table.or(empty)).toBeVisible()
  if (await empty.isVisible()) return {}

  const rows = await table.locator('tbody tr').evaluateAll((elements) =>
    elements.map((row) => {
      // The row's header as a screen reader reads it: the code, then
      // the name, without the symbol that is only drawn
      const words: string[] = []
      const walker = document.createTreeWalker(
        row.querySelector('th')!,
        NodeFilter.SHOW_TEXT
      )
      while (walker.nextNode()) {
        const text = walker.currentNode
        if (!text.parentElement?.closest('[aria-hidden]')) {
          words.push(text.textContent ?? '')
        }
      }
      return {
        asset: words.join(' '),
        cells: [...row.querySelectorAll('td')].map(
          (cell) => (cell as HTMLElement).innerText
        ),
      }
    })
  )
  const balances: Record<string, Balance> = {}
  for (const { asset, cells } of rows) {
    const [available, pending, locked] = cells.map(units)
    balances[asset.trim().split(/\s+/)[0]] = { available, pending, locked }
  }
  return balances
}

/** One asset's balance, or nothing held. */
export function balanceOf(
  balances: Record<string, Balance>,
  code: string
): Balance {
  return balances[code] ?? NONE
}
