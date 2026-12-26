import { atEachWidth } from '../support/axe'
import {
  BACKGROUND,
  depositAndWait,
  enterFreshCode,
  releaseHold,
  requestWithdrawal,
  statusOf,
} from '../support/flows'
import { expect, test } from '../support/test'

test('a large release takes two people: Riley asks, and Morgan approves', async ({
  signedIn,
  tick,
}) => {
  const jordan = await signedIn('jordan')
  await depositAndWait(jordan, '600.00')
  // Cents that end in 66 are held, and the amount is over the setting
  // of this run (support/settings.ts)
  const transferId = await requestWithdrawal(jordan, 'jordan', '410.66')
  await expect(statusOf(jordan)).toHaveText('In review', BACKGROUND)

  const riley = await signedIn('riley')
  await test.step('Riley asks, and nothing is released', async () => {
    await riley.goto('/ops/holds')
    await riley.getByRole('link', { name: '$410.66', exact: true }).click()
    await expect(
      riley.getByText(/takes two people at this amount/)
    ).toBeVisible()
    await releaseHold(riley, 'riley', {
      label: 'Ask to release',
      amount: '$410.66',
      reason: 'Known counterparty',
      whileAsked: async (dialog) => {
        await expect(dialog).toContainText('This only asks.')
      },
    })
    await expect(
      riley
        .getByRole('region', { name: 'Decision' })
        .getByText('Asked. Nothing has changed yet', { exact: false })
    ).toBeVisible()
    await expect(statusOf(riley)).toHaveText('Open')
    await expect(
      riley.getByRole('button', { name: 'Ask to release' })
    ).toBeDisabled()
    await atEachWidth(riley, 'a hold that was asked about')
  })

  await test.step('Riley cannot approve it', async () => {
    await riley.getByRole('link', { name: 'Open the request' }).click()
    await expect(
      riley.getByRole('heading', { level: 1, name: 'Release a hold' })
    ).toBeVisible()
    await expect(riley.getByRole('button', { name: 'Approve' })).toBeDisabled()
    await expect(riley.getByRole('button', { name: 'Withdraw' })).toBeEnabled()
  })

  const morgan = await signedIn('morgan')
  await test.step('Morgan finds it, reads what it does, and approves', async () => {
    await morgan.goto('/ops/approvals')
    await atEachWidth(morgan, 'the queue of approvals')
    await morgan.getByRole('link', { name: 'Release a hold' }).click()
    await expect(morgan.getByRole('heading', { level: 1 })).toContainText(
      '$410.66'
    )
    await expect(
      morgan
        .getByRole('region', { name: 'What was asked for' })
        .getByText('Riley Chen', { exact: true })
    ).toBeVisible()
    // Why Riley asked, for the one who decides
    await expect(
      morgan
        .getByRole('region', { name: 'What was asked for' })
        .getByText('Known counterparty')
    ).toBeVisible()
    await atEachWidth(morgan, 'a request to approve')
    await morgan.getByRole('button', { name: 'Approve' }).click()
    await morgan
      .getByRole('dialog', { name: 'Approve this request?' })
      .getByRole('button', { name: 'Approve' })
      .click()
    // The code is for this request, and says what it does and who asked
    await enterFreshCode(
      morgan,
      'morgan',
      'Release a hold of $410.66',
      async (dialog) => {
        await expect(dialog.getByText('Riley Chen')).toBeVisible()
        await expect(dialog.getByText('Known counterparty')).toBeVisible()
      }
    )
    await expect(statusOf(morgan)).toHaveText('Approved')
    await expect(
      morgan.getByText('Morgan Diaz approved it, and it is done.')
    ).toBeVisible()
  })

  await test.step('it is paid out, and the hold names them both', async () => {
    await morgan.goto(`/ops/transfers/${transferId}`)
    await expect(async () => {
      await tick()
      await morgan.reload()
      await expect(statusOf(morgan)).toHaveText('Settled', { timeout: 1_000 })
    }).toPass({ ...BACKGROUND, intervals: [1_000, 2_000] })
    await morgan.getByRole('link', { name: 'Open the hold' }).click()
    await expect(statusOf(morgan)).toHaveText('Released')
    await expect(
      morgan.getByText(
        'Known counterparty. Asked for by Riley Chen, approved by Morgan Diaz.'
      )
    ).toBeVisible()
  })
})
