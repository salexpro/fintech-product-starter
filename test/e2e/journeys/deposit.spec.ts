import {
  BACKGROUND,
  recordStatuses,
  requestDeposit,
  statusOf,
  transferOf,
} from '../support/flows'
import {
  balanceOf,
  balancesOnScreen,
  units,
  type Balance,
} from '../support/money'
import { expect, test } from '../support/test'

test('a deposit is pending until the bank settles it, and only then can it be spent', async ({
  signedIn,
}) => {
  const page = await signedIn('jordan')
  const amount = units('120.00')
  const before = balanceOf(await balancesOnScreen(page), 'USD')
  const shown = await recordStatuses(page)

  const id = await test.step('Jordan asks for a deposit of $120.00', () =>
    requestDeposit(page, '120.00'))

  // A look reads the balance on the home page, then the transfer. A
  // transfer only moves forward, so one still processing at the second
  // read was processing at the first, and a balance that holds the
  // money was read after the bank settled it. The judgement below rests
  // on that order, and not on how fast the mock bank or the runner is.
  const looks: { usd: Balance; state: string }[] = []
  const look = async () => {
    const usd = balanceOf(await balancesOnScreen(page), 'USD')
    const { state } = await transferOf(page, id)
    looks.push({ usd, state })
    return looks.at(-1)!
  }

  await test.step('the deposit says it is processing', async () => {
    await expect(statusOf(page)).toHaveText('Processing')
    await expect(page.getByText('$120.00', { exact: true })).toBeVisible()
    await expect(
      page.getByText('Your bank is moving the money.', { exact: false })
    ).toBeVisible()
  })

  await test.step('once the bank has it, the money shows as pending', async () => {
    // The ledger moves when the bank takes the instruction, a moment
    // after the request, in background work the request kicked off
    await expect
      .poll(async () => {
        const { usd, state } = await look()
        return usd.pending === before.pending + amount || state !== 'processing'
      }, BACKGROUND)
      .toBe(true)
  })

  await test.step('the bank settles it, and the page says so by itself', async () => {
    await page.goto(`/app/transfers/${id}`)
    await expect(statusOf(page)).toHaveText('Completed', BACKGROUND)
    await expect(
      page.getByText(
        'The money arrived and was added to your available balance.'
      )
    ).toBeVisible()
    const { usd } = await look()
    expect(usd.available).toBe(before.available + amount)
    expect(usd.pending).toBe(before.pending)
  })

  await test.step('it was processing before it was completed, and the money was available only once it was', async () => {
    const completedAt = shown.indexOf('Completed')
    expect(shown[0]).toBe('Processing')
    expect(completedAt).toBeGreaterThan(0)
    expect(shown.slice(completedAt)).not.toContain('Processing')

    for (const { usd, state } of looks) {
      if (state === 'processing') {
        expect(usd.available).toBe(before.available)
      }
      if (usd.available !== before.available) {
        expect(state).toBe('completed')
        expect(usd.available).toBe(before.available + amount)
      }
    }
    // A runner so slow that the bank settled before the first look
    // still passes, and says so
    const underWay = looks.filter(
      ({ usd, state }) =>
        state === 'processing' && usd.pending === before.pending + amount
    )
    if (underWay.length === 0) {
      test.info().annotations.push({
        type: 'note',
        description: 'No look caught the money as pending: it settled first.',
      })
    }
  })
})
