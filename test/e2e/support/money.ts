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

/** Dollars as the screen writes them: "$1,000.00" for "1000.00". */
export const dollars = (amount: string) =>
  `$${amount.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`

/** What a customer has of one asset, as the home page says it. */
export interface Balance {
  /** What is held, less what is set aside and what is not here yet. */
  available: bigint
  /** On its way, whether the total counts it already or not. */
  pending: bigint
  /** Set aside for a request. */
  locked: bigint
}

const NONE: Balance = { available: 0n, pending: 0n, locked: 0n }

/** The amount of the line that ends in these words, or none without one. */
function amountOf(lines: string[], words: string): bigint {
  const line = lines.find((text) => text.replace(/^\S+ /, '') === words)
  return line ? units(line) : 0n
}

/**
 * What the customer has, as "What you hold" on the home page shows it, by
 * asset code. An asset that is not on the list holds nothing.
 *
 * Read at the width of a desktop, where the first column has the name and
 * the quantity ("Acme Robotics", "2 ACME"), and the last one the value and
 * what is not free ("$256.80", "$125.00 set aside").
 */
export async function balancesOnScreen(
  page: Page
): Promise<Record<string, Balance>> {
  await page.goto('/app')
  const table = page.getByRole('table', { name: 'What you hold, by asset' })
  const empty = page.getByText(
    'Dollars, ACUSD and shares show here once you have some.'
  )
  await expect(table.or(empty)).toBeVisible()
  if (await empty.isVisible()) return {}

  const rows = await table.locator('tbody tr').evaluateAll((elements) =>
    elements.map((row) => {
      const linesOf = (element: Element | null | undefined) =>
        (element as HTMLElement).innerText.split('\n').filter(Boolean)
      return {
        // Around the link, so without the mark that is only drawn
        what: linesOf(row.querySelector('th a')?.parentElement),
        worth: linesOf(row.querySelector('td:last-of-type')),
      }
    })
  )
  const balances: Record<string, Balance> = {}
  for (const {
    what: [, quantity],
    worth: [value, ...notFree],
  } of rows) {
    const code = quantity.trim().split(/\s+/).at(-1) as string
    // Dollars are worth what they are, so only their code stands there
    const held = units(quantity.trim() === code ? value : quantity)
    const locked = amountOf(notFree, 'set aside')
    const due = amountOf(notFree, 'on its way')
    balances[code] = {
      available: held - locked - due,
      pending: due + amountOf(notFree, 'more on its way'),
      locked,
    }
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
